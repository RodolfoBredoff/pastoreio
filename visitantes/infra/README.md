# visitantes/infra

Terraform do Sistema_Visitantes. Estado local e próprio (`terraform.tfstate` nesta pasta), separado dos estados do Pastoreio em `aws/terraform*`. Mesmas convenções de lá: perfil SSO `pastoreio`, `us-east-1`, `allowed_account_ids` e `default_tags`.

## Banco e segredos (tarefa 2.1)

| Arquivo | Recursos |
|---|---|
| `database.tf` | Cluster Aurora DSQL de região única com `deletion_protection_enabled` e `prevent_destroy`; cofre, role, plano diário (03:00 em São Paulo, retenção de 35 dias) e seleção do AWS Backup |
| `secrets.tf` | SecureStrings `/visitantes/origin-verify-secret` e `/visitantes/session-pepper` |
| `iam-lambda.tf` | Role `visitantes-api-role`: `dsql:DbConnect` no cluster, `ses:SendEmail` na identidade `skillia.click` só com From `nao-responder@skillia.click`, `ssm:GetParameter` em `/visitantes/*` e escrita no log group `/aws/lambda/visitantes-api` |
| `outputs.tf` | Identificador, ARN e endpoint do cluster, ARN da role, nomes dos parâmetros, cofre e plano de backup |

## Borda e API (tarefa 2.3)

| Arquivo | Recursos |
|---|---|
| `edge.tf` | Certificado ACM de `visitantes.skillia.click` validado por DNS; bucket `pastoreio-visitantes-web` (privado, OAC, SSE-S3, versionamento, versões antigas apagadas depois de 30 dias, sem HTTP); CloudFront com a Function `visitantes-spa-fallback`, a response headers policy `visitantes-security-headers` e o comportamento `/api/*`; alias A e AAAA no Route 53 |
| `api.tf` | Log group `/aws/lambda/visitantes-api` (30 dias); Lambda `visitantes-api` (`nodejs24.x`, arm64, 512 MB, 29 s); HTTP API com a rota `ANY /api/{proxy+}` (payload 2.0) e limite de 20 rps com rajada de 40 no estágio `$default` |
| `functions/spa-fallback.js` | CloudFront Function (viewer-request): caminho sem extensão vira `/index.html`; `/api` e `/api/*` nunca são reescritos |
| `outputs.tf` | `site_url`, `web_bucket_name`/`_arn`, `cloudfront_distribution_id`/`_arn`, `cloudfront_domain_name`, `api_gateway_id`/`_endpoint`, `lambda_function_name`/`_arn`, `lambda_log_group_name`, `acm_certificate_arn` |

Como os pedaços se ligam:

- `/*` vai para o S3, com cache (`Managed-CachingOptimized`) e a Function de fallback da SPA. Não há `custom_error_response`: ele valeria para a distribuição inteira e transformaria os 404 da API em `index.html`.
- `/api/*` vai para o API Gateway sem cache (`Managed-CachingDisabled`), com `Managed-AllViewerExceptHostHeader` (repassa Cookie, Origin e query string) e o cabeçalho `X-Origin-Verify` com o valor de `random_password.origin_verify`. Se o navegador mandar um cabeçalho com esse nome, o CloudFront troca pelo valor daqui.
- A response headers policy vale para os dois caminhos: HSTS de 2 anos, CSP `default-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin` e `X-Content-Type-Options: nosniff`.
- A Lambda recebe só nomes e endereços nas variáveis: `DSQL_ENDPOINT`, `ORIGIN_VERIFY_SECRET_PARAM`, `SESSION_PEPPER_PARAM`, `ALLOWED_ORIGIN` e `SES_FROM_ADDRESS`. Os valores secretos ela lê do SSM.

### Código da Lambda

O Terraform cria a função com um pacote provisório (`data.archive_file.lambda_placeholder`, gerado em `.build/` no plan) que responde 503 a tudo. Quem publica o código real é o CI (tarefa 20.1), com `aws lambda update-function-code`. A função tem `ignore_changes = [filename, source_code_hash]`: sem isso, todo plan depois de um deploy do CI tentaria voltar para o pacote provisório. O resto da configuração (runtime, memória, timeout, variáveis, handler) continua no Terraform.

O zip do CI precisa ter `handler.mjs` na raiz, exportando `handler` (é o que `npm run build -w @visitantes/api` gera em `api/dist/handler.mjs`), porque o handler configurado é `handler.handler`.

### Testes da Function

```sh
cd visitantes/infra
node --test functions/spa-fallback.test.mjs
```

## E-mail e role de deploy (tarefa 2.4)

| Arquivo | Recursos |
|---|---|
| `email.tf` | Identidade de domínio `skillia.click` no SES (SESv2, Easy DKIM RSA 2048); 3 CNAMEs `<token>._domainkey.skillia.click`; MAIL FROM `bounce.skillia.click` com MX e SPF; DMARC `p=none` em `_dmarc.skillia.click` |
| `iam-deploy.tf` | Leitura do provider OIDC do GitHub que já existe; role `visitantes-github-deploy-role` e a policy dela |
| `outputs.tf` | `ses_identity_arn`, `ses_dkim_status`, `ses_verified_for_sending`, `ses_mail_from_domain`, `github_deploy_role_arn` |

### DNS do e-mail

Registros criados na zona `skillia.click` (lida antes, em dezembro de 2026: não havia TXT, MX nem DMARC no apex, nem nada em `bounce.` ou `_domainkey.`):

| Nome | Tipo | Valor |
|---|---|---|
| `<token1..3>._domainkey.skillia.click` | CNAME | `<token>.dkim.amazonses.com` |
| `bounce.skillia.click` | MX | `10 feedback-smtp.us-east-1.amazonses.com` |
| `bounce.skillia.click` | TXT | `v=spf1 include:amazonses.com ~all` |
| `_dmarc.skillia.click` | TXT | `v=DMARC1; p=none` |

Nenhum deles usa `allow_overwrite`: se um registro com o mesmo nome e tipo aparecer antes do apply, o apply falha em vez de sobrescrever.

- O DKIM assina com `d=skillia.click` e o MAIL FROM fica em um subdomínio dele, então SPF e DKIM ficam alinhados com o From `nao-responder@skillia.click`.
- `behavior_on_mx_failure = USE_DEFAULT_VALUE`: se o MX de `bounce.` sumir, o SES volta para o MAIL FROM padrão (amazonses.com) e continua enviando.
- O DMARC vale para o domínio inteiro, inclusive para as zonas delegadas `grifo.` e `library.` se elas não tiverem DMARC próprio. Com `p=none`, nenhuma entrega muda. Se não quiser esse registro agora, apague o recurso `aws_route53_record.dmarc` antes do apply.
- Sem configuration set: bounces e reclamações já vão para a lista de supressão da conta (`BOUNCE` e `COMPLAINT`), e a policy da Lambda continua só com o ARN da identidade.

Depois do apply, a verificação leva de minutos a algumas horas (até 72 h). Para conferir:

```sh
aws sesv2 get-email-identity --email-identity skillia.click --profile pastoreio --region us-east-1 \
  --query '{dkim:DkimAttributes.Status,envio:VerifiedForSendingStatus,mailFrom:MailFromAttributes.MailFromDomainStatus}'
terraform apply -refresh-only   # atualiza o output ses_dkim_status no estado (só com aprovação)
```

### Saída do sandbox do SES (decisão do Operador_Plataforma)

A conta está no sandbox (`ProductionAccessEnabled=false`, 200 e-mails por dia, 1 por segundo). No sandbox o SES só entrega para endereços verificados e confere a permissão da Lambda também contra a identidade do destinatário, que não está na policy. Na prática, convites e redefinições só funcionam fora do sandbox, e isso é necessário antes do `create-org` da tarefa 20.2.

O pedido não é feito pelo Terraform. Pré-requisitos: apply desta pasta e `DkimAttributes.Status = SUCCESS`. A AWS responde em até 96 h e pode abrir o site informado; se possível, publique antes pelo menos a tela de login. Comando (troque `<seu-email>`):

```sh
aws sesv2 put-account-details --profile pastoreio --region us-east-1 \
  --production-access-enabled \
  --mail-type TRANSACTIONAL \
  --website-url https://visitantes.skillia.click \
  --additional-contact-email-addresses <seu-email> \
  --contact-language EN

aws sesv2 get-account --profile pastoreio --region us-east-1 \
  --query '{producao:ProductionAccessEnabled,revisao:Details.ReviewDetails}'
```

O campo de descrição do caso de uso (`UseCaseDescription`) está obsoleto na API. A AWS costuma pedir os detalhes no caso de suporte que abre depois do pedido. Texto para responder (o caso é em inglês, a tradução vem em seguida):

> **English**
>
> Sistema_Visitantes (https://visitantes.skillia.click) is a small web application that churches use to follow up with first-time visitors. There is no public sign-up: accounts are created only by the manager of each church (or, for the first manager, by the platform operator).
>
> We will send only transactional e-mail, from nao-responder@skillia.click, one message per recipient, always triggered by a user action:
> 1. Account invitation: when a manager creates an account for a volunteer, that person receives one e-mail with a link to set a password. The link expires in 7 days.
> 2. Password reset: when a user requests it on the "forgot password" page. The link is single-use and expires in 1 hour.
>
> We do not send marketing, newsletters or any message to the visitors themselves, and we do not buy, rent or import mailing lists. Recipients are church staff and volunteers whose address was entered by their own manager.
>
> Expected volume: fewer than 100 e-mails per month, plus a one-time batch of a few dozen invitations when existing users are migrated from our previous system. The default production quota is more than enough.
>
> Bounces and complaints: the account-level suppression list is enabled for bounces and complaints, so SES stops sending to those addresses. If an invitation does not arrive, the manager corrects the address and resends it. The operator monitors the bounce and complaint rates in the SES reputation dashboard. The domain skillia.click is verified with Easy DKIM (2048-bit), uses a custom MAIL FROM domain (bounce.skillia.click) with SPF, and publishes a DMARC record. Messages are short, in Portuguese, and state the system name, why the message was sent and the link.
>
> **Português**
>
> O Sistema_Visitantes (https://visitantes.skillia.click) é uma aplicação web pequena que igrejas usam para acompanhar quem visitou pela primeira vez. Não há cadastro público: as contas são criadas só pelo gestor de cada igreja (ou, no caso do primeiro gestor, pelo operador da plataforma).
>
> Vamos enviar só e-mails transacionais, de nao-responder@skillia.click, uma mensagem por destinatário, sempre disparada por uma ação do usuário:
> 1. Convite de conta: quando um gestor cria a conta de um voluntário, a pessoa recebe um e-mail com um link para definir a senha. O link expira em 7 dias.
> 2. Redefinição de senha: quando o usuário pede na página "esqueci a senha". O link é de uso único e expira em 1 hora.
>
> Não enviamos marketing, newsletters nem mensagens para os visitantes, e não compramos, alugamos ou importamos listas. Os destinatários são membros da equipe e voluntários cujo e-mail foi informado pelo próprio gestor.
>
> Volume esperado: menos de 100 e-mails por mês, mais um lote único de algumas dezenas de convites quando os usuários atuais forem migrados do sistema anterior. A cota padrão de produção sobra.
>
> Bounces e reclamações: a lista de supressão da conta está ligada para bounces e reclamações, então o SES para de enviar para esses endereços. Se um convite não chegar, o gestor corrige o endereço e reenvia. O operador acompanha as taxas de bounce e reclamação no painel de reputação do SES. O domínio skillia.click é verificado com Easy DKIM (2048 bits), usa MAIL FROM próprio (bounce.skillia.click) com SPF e publica DMARC. As mensagens são curtas, em português, e dizem o nome do sistema, o motivo do envio e o link.

### Role de deploy do GitHub

- **Provider OIDC**: `token.actions.githubusercontent.com` já existe na conta (audiência `sts.amazonaws.com`) e é gerenciado pelo Terraform do Pastoreio em `aws/terraform/main.tf`. Aqui ele só é lido por `data "aws_iam_openid_connect_provider"`; não apague o recurso de lá sem trazer o provider para cá.
- **Quem assume**: só jobs de `RodolfoBredoff/pastoreio` no branch `main` (`sub = repo:RodolfoBredoff/pastoreio:ref:refs/heads/main`, `aud = sts.amazonaws.com`, os dois com `StringEquals`). O repositório usa o template padrão do claim `sub`. Pull requests (`...:pull_request`), outros branches, tags e jobs com `environment:` (`...:environment:<nome>`) não conseguem assumir.
- **O que pode**:

| Serviço | Ações | Recurso |
|---|---|---|
| S3 | `ListBucket` | `arn:aws:s3:::pastoreio-visitantes-web` |
| S3 | `GetObject`, `PutObject`, `DeleteObject` | `arn:aws:s3:::pastoreio-visitantes-web/*` |
| CloudFront | `CreateInvalidation`, `GetInvalidation` | a distribuição de `edge.tf` |
| Lambda | `UpdateFunctionCode`, `GetFunction`, `GetFunctionConfiguration` | `arn:aws:lambda:us-east-1:697697503238:function:visitantes-api` |

O workflow da tarefa 20.1 precisa de `permissions: { id-token: write, contents: read }` e de `aws-actions/configure-aws-credentials` com `role-to-assume` igual ao output `github_deploy_role_arn` (não é segredo; pode ficar como variável do repositório). Comandos cobertos: `aws s3 sync --delete` (sem `--acl`), `aws cloudfront create-invalidation` e `wait invalidation-completed`, `aws lambda update-function-code` e `wait function-updated`.

**Migrations no CI.** O CI aplica as migrations do DSQL como `admin`, o que exige `dsql:DbConnectAdmin` no cluster. Esta role não tem essa ação: as migrations usam a role separada de `iam-migrate.tf` (ver "Role das migrations").

## Role das migrations (tarefa 20.1)

| Arquivo | Recursos |
|---|---|
| `iam-migrate.tf` | Role `visitantes-github-migrate-role` e a policy dela |
| `outputs.tf` | `github_migrate_role_arn` |

- **Quem assume**: a mesma confiança da role de deploy (`repo:RodolfoBredoff/pastoreio:ref:refs/heads/main`, `aud = sts.amazonaws.com`, `StringEquals`), com o mesmo provider OIDC.
- **O que pode**: só `dsql:DbConnectAdmin` no ARN do cluster. O `@aws-sdk/dsql-signer` assina o token localmente, e a autorização acontece na conexão.
- **Por que separada**: menor privilégio. O acesso de admin ao banco existe só no job `migrate` do `visitantes.yml`; o job `deploy`, que publica a Lambda e o portal, nunca recebe essa credencial. E o job `migrate` não consegue mexer no S3, no CloudFront nem na Lambda.

Como o resto desta pasta, só entra na AWS com `terraform apply` aprovado. Até lá, o job `migrate` falha ao assumir a role e o deploy não roda.

## Como aplicar

```sh
aws sso login --profile pastoreio
cd visitantes/infra
terraform init
terraform plan -lock-timeout=5m -out=tfplan-email
terraform apply tfplan-email   # só com aprovação
```

Um arquivo de plano só pode ser aplicado sobre o estado em que foi gerado. Aplicar um deles deixa os outros desatualizados.

Depois do apply, a ligação do papel de banco com a role da Lambda é feita em SQL, pelas migrations (tarefa 2.2), como `admin`:

```sql
CREATE ROLE app_user WITH LOGIN;
AWS IAM GRANT app_user TO '<terraform output -raw lambda_role_arn>';
```

## Segredos

Nenhum valor fica no repositório.

- `origin-verify-secret` vem de um `random_password` comum, e o valor fica no `terraform.tfstate` local. O CloudFront precisa do valor no `custom_header`, que não tem argumento write-only, então ele iria para o estado de qualquer jeito. Para trocar: `terraform apply -replace=random_password.origin_verify`. O SSM e o CloudFront mudam no mesmo apply, mas a distribuição leva alguns minutos para propagar e a Lambda guarda o valor em cache: durante esse intervalo algumas chamadas podem receber 403.
- `session-pepper` vem de um `random_password` efêmero gravado por `value_wo`, então não fica no plano nem no estado. Só a Lambda lê o valor, direto do SSM. Para trocar: incrementar `value_wo_version` em `secrets.tf` e aplicar. As sessões abertas deixam de valer.

O `terraform.tfstate` e os arquivos de plano (`tfplan*`) contêm segredo: não commitar, não compartilhar. O `.gitignore` desta pasta cobre estado, planos, `*.tfvars` e `.build/`.

## Observações

- O opt-in do tipo DSQL no AWS Backup já está ligado na conta. É uma configuração da conta inteira, por isso não é gerenciada aqui.
- Excluir o cluster exige dois passos deliberados: tirar o `prevent_destroy` e aplicar `deletion_protection_enabled = false`.
- A identidade `skillia.click` é criada em `email.tf` (tarefa 2.4). O envio só funciona depois do apply, da verificação do DKIM e da saída do sandbox (ver "Saída do sandbox do SES").
- O cluster tem criptografia em repouso com chave da AWS e só aceita conexões TLS (Req. 16.4).
- A cota de execuções simultâneas de Lambda da conta é 10 (dezembro de 2026), dividida com as outras Lambdas da conta. Por isso a função não usa `reserved_concurrent_executions`: a AWS exige que pelo menos 10 fiquem sem reserva. Se aparecer `429 TooManyRequestsException`, pedir aumento no Service Quotas (`Lambda > Concurrent executions`).
- A primeira criação do CloudFront leva de 5 a 15 minutos, e a validação do certificado espera o DNS propagar.
