# EC2 sob demanda: liga ao acessar, desliga após 10 min sem uso

Objetivo: o painel (pg.skillia.click) abre a qualquer hora sem deixar a EC2 ligada o dia todo.
Nenhuma função do app muda. Contexto e custos: ver análise de custo (nov/2026).

## Como funciona

```mermaid
sequenceDiagram
  autonumber
  participant U as Usuário
  participant CF as CloudFront
  participant L as Lambda sob demanda
  participant EC2 as EC2
  participant R53 as Route 53 (pg-origin)

  U->>CF: abre pg.skillia.click
  CF->>R53: resolve pg-origin → 192.0.2.1 (sumidouro)
  CF-->>U: sem conexão → 504 → página "acordando" (503)
  U->>L: POST /__pg/wake (JavaScript da página)
  L->>EC2: StartInstances
  EC2-->>L: evento "running"
  L->>R53: UPSERT pg-origin → IP público da EC2
  loop a cada 4 s
    U->>L: GET /__pg/status
    U->>CF: GET /api/health (JSON = pronto)
  end
  U->>CF: recarrega a página: app normal
  Note over EC2: sem requisição de usuário por 10 min
  EC2->>EC2: backup se preciso, sync final, poweroff (stop)
  EC2-->>L: evento "stopping/stopped"
  L->>R53: UPSERT pg-origin → 192.0.2.1
```

| Peça | Onde | Papel |
|---|---|---|
| Rastreador de atividade | `lib/activity-tracker.ts`, `instrumentation.ts` | Guarda a hora da última requisição **de usuário** (ignora `/api/health`, `/api/cron/*`, `/api/internal/*`) |
| Endpoint | `GET /api/internal/idle` | Segundos de ociosidade. Exige `Authorization: Bearer $CRON_SECRET` |
| Verificador | `scripts/pastoreio-idle-check.sh` + `install-idle-shutdown.sh` | Timer de 1 min na EC2. Desliga com travas de segurança |
| Lambda | `aws/terraform-sob-demanda/` | Página "acordando", ligar a EC2, manter o DNS do origin |
| DNS do origin | Route 53 `pg-origin.skillia.click` | IP real com a EC2 ligada; `192.0.2.1` (RFC 5737, nunca roteado) com ela parada. **Nunca é apagado** |
| CloudFront | `scripts/cloudfront-sob-demanda.sh` | Origin estável, página de erro 502/503/504 → `/__pg/waking`, roteamento `/__pg/*` |
| Aviso no app | `components/system/wake-on-demand.tsx` | Se um `fetch` do app cair na página "acordando", pede para ligar e mostra aviso |
| Deploy | `.github/workflows/deploy-aws.yml` | Liga a EC2 antes de publicar |

### Por que o DNS nunca é apagado
A zona `skillia.click` tem TTL negativo de 900 s (SOA). Se o registro fosse removido, um NXDOMAIN
poderia ficar em cache por até 15 min depois do boot. Com o IP sumidouro a resposta é sempre positiva
(TTL 30 s) e o CloudFront falha em segundos (conexão expira em 3 s, 2 tentativas) em vez de esperar.

### Travas do desligamento (na dúvida, NÃO desliga)
- ligada há menos de 10 min; alertas, sincronização ou backup em andamento; deploy/migração/`pg_dump`;
- contador de atividade inativo (`installed=false`), segredo ausente/incorreto, resposta inválida do app;
- app sem resposta só desliga após 30 min de boot;
- antes de desligar: backup do banco (se o último tem mais de 20 h) e uma última sincronização do buffer offline.

## Pré-requisitos e armadilhas
- A conta correta é a **697697503238**. O `[default]` do `~/.aws/credentials` aponta para outra conta;
  use sempre `--profile pastoreio` (os scripts e o Terraform já travam isso).
- O nome `origin.skillia.click` **já existe** na zona (A para um IP antigo). Não é usado aqui; o nome novo é
  `pg-origin.skillia.click`. Revise o antigo antes de apagar.
- O plano gratuito do CloudFront aceita 5 roteamentos **no total, contando o padrão** (a API recusa com
  "More than 5 cache behaviors"). Eram 4 específicos + o padrão. Para abrir vaga ao `/__pg/*`, o
  roteamento `/login` foi **removido em 02/12/2026**: ele era idêntico ao padrão nos 13 campos
  (mesma origem e políticas), portanto sem efeito. Hoje: `/invite-covers/*`, `/offline-api/*`,
  `/lista-presenca*`, `/__pg/*` + padrão. Para voltar ao estado anterior: `--stage restore` com o backup.
- `update-origin.service` (na EC2) reescreve o origin a cada boot e **desfaria** o nome estável.
  Desative-o na virada: `sudo systemctl disable --now update-origin.service`.

## Roteiro de implantação (cada etapa só com aprovação)

Tudo antes da etapa 5 é aditivo e reversível, e não muda o que os usuários veem.

1. **Terraform** (recursos novos; nenhum existente é alterado):
   ```bash
   npm run build:ondemand-lambda
   cd aws/terraform-sob-demanda && terraform init && terraform plan -out=tfplan   # revisar
   terraform apply tfplan
   ```
   Cria: Lambda, role, Function URL, OAC, regra do EventBridge e a permissão do GitHub para ligar a EC2.
2. **Criar o registro do origin** (EC2 parada → cria já com o IP sumidouro):
   ```bash
   aws --profile pastoreio lambda invoke --function-name pastoreio-sob-demanda \
     --cli-binary-format raw-in-base64-out \
     --payload '{"rawPath":"/__pg/status","requestContext":{"http":{"method":"GET","path":"/__pg/status"}},"headers":{}}' /dev/stdout
   aws --profile pastoreio route53 list-resource-record-sets --hosted-zone-id Z00559931R9DTDEAYXIBP \
     --query "ResourceRecordSets[?Name=='pg-origin.skillia.click.']"
   ```
3. **Deploy do app** (merge/push na `main`): publica o rastreador, o endpoint e o aviso no navegador.
   O workflow já liga a EC2 sozinho. Verificação na EC2 (SSM):
   `curl -s -H "Authorization: Bearer $CRON_SECRET" http://127.0.0.1/api/internal/idle` → `"installed":true`.
4. **Verificador em simulação** (na EC2): `sudo bash scripts/install-idle-shutdown.sh --dry-run` e
   `sudo bash scripts/install-attendance-sync-timer.sh`. Conferir `cat /var/lib/pastoreio/last-decision`
   ("SIMULAÇÃO: desligaria agora") depois de 10 min sem uso.
5. **CloudFront** (esta é a etapa que afeta os usuários):
   ```bash
   ./scripts/cloudfront-sob-demanda.sh --stage apply \
     --lambda-domain "$(terraform -chdir=aws/terraform-sob-demanda output -raw lambda_origin_domain)" \
     --lambda-oac-id  "$(terraform -chdir=aws/terraform-sob-demanda output -raw lambda_oac_id)"        # simulação
   # conferir o diff; depois repetir com --apply e esperar Status = Deployed
   ```
   Na EC2: `sudo systemctl disable --now update-origin.service`.
6. **Teste de ponta a ponta**: parar a EC2 pelo console, abrir pg.skillia.click e acompanhar a página "acordando" até o app.
7. **Valer de verdade**: `sudo bash scripts/install-idle-shutdown.sh --live`.
8. **Agendamentos do EventBridge Scheduler** (feito em 02/12/2026): removidos `stop-instances-pgs`
   (00:00) e `stop-instances-pgs-2` (11:00), porque o desligamento passou a ser do verificador de
   ociosidade (um corte às 11:00 derrubaria quem estivesse usando). `start-instances-pgs` passou de
   08:00 para **08:15** e é o **único** início agendado: liga a máquina para os alertas das 08:20 rodarem na
   hora, e o verificador a desliga cerca de 10 min depois. Custo: ~12 min por dia (~US$ 0,16/mês).
   Os agendamentos da outra EC2 (`pe-descalco`) não foram tocados. Backup em JSON dos três em
   `~/.pastoreio/scheduler-backups/<data>/`.

## Estado validado em produção (02/12/2026)
| Fase | Resultado medido |
|---|---|
| EC2 parada → visita ao site | página "acordando" em menos de 1 s (HTTP 503) |
| Visita → app de volta (Chrome real) | **76 s**, com 1 pedido de ligar |
| DNS `pg-origin` | sumidouro `192.0.2.1` com a EC2 parada; IP real em ~17 s depois que ela liga |
| Ociosidade → desligamento | ~10 min 50 s após o último acesso, com backup e sincronização antes |

## Reversão
| Se… | Faça |
|---|---|
| Algo errado no CloudFront | `./scripts/cloudfront-sob-demanda.sh --stage restore --backup ~/.pastoreio/cloudfront-backups/<arquivo> --apply` (cada execução grava um backup) |
| Desligando quando não deve | `sudo systemctl disable --now pastoreio-idle.timer` (ou reinstale com `--dry-run`) |
| Quer voltar ao modelo antigo | restore do CloudFront + `sudo systemctl enable --now update-origin.service` + recriar os agendamentos de parada a partir do backup JSON (`aws scheduler create-schedule --cli-input-json`, removendo `Arn`, `CreationDate`, `LastModificationDate`) + `sudo systemctl disable --now pastoreio-idle.timer` |
| Remover a infra nova | `terraform -chdir=aws/terraform-sob-demanda destroy` (o registro `pg-origin` criado pela Lambda precisa ser apagado à mão) |

## Operação
- Ver a última decisão do verificador: `cat /var/lib/pastoreio/last-decision`; histórico: `journalctl -u pastoreio-idle.service -n 30 --no-pager`.
- Ver o que a Lambda fez: `aws --profile pastoreio logs tail /aws/lambda/pastoreio-sob-demanda --since 1h`.
- Mudar o tempo de ociosidade: `sudo bash scripts/install-idle-shutdown.sh --live --limit 900`.
- Custo de abuso: o pior caso (alguém mantendo a máquina sempre ligada) equivale a deixá-la 24 h ligada (~US$ 19/mês); só o JavaScript da página "acordando" liga a máquina (robôs que só leem HTML não ligam).

## Limitações conhecidas
- A primeira visita depois de um período ocioso espera cerca de 1 a 3 minutos (a medir).
- Um POST feito exatamente no momento em que a máquina está desligada falha (o app mostra a mensagem
  "servidor ligando"); a fila offline do PWA continua valendo para a chamada sem internet.
- A Lambda da lista de presença offline (`/offline-api/*`) não é afetada, a menos que o CloudFront a falhe com 502/503/504.
