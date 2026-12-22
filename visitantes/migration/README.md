# Ferramenta_Migração

Cópia única dos dados do módulo Visitantes do Pastoreio (v1) para o Sistema_Visitantes (Req. 14).

| Arquivo | Papel | Tarefa |
|---|---|---|
| `src/export-v1.sql` | Consulta somente leitura que monta o JSON da v1 | 21.1 |
| `src/export-v1.sh` | Roda o SQL na EC2, confere, envia ao S3 com SSE e apaga o arquivo local | 21.1 |
| `src/v1-export.ts` | Tipos do export, esquema `zod` (formato e integridade) e `readV1Export` | 21.1 |
| `src/fixtures/export-v1.sample.json` | Exemplo com dados fictícios, aceito pelo esquema | 21.1 |
| `src/map-v1.ts` | Mapeamento puro do export para as linhas do destino | 21.2 |
| `src/reconcile.ts` | Reconciliação pura com o que já existe no destino (organização, e-mails, nomes) | 21.4 |
| `src/run.ts` | CLI `migrate:v1`: dry-run, gravação em lotes no DSQL e relatório origem × destino | 21.4 |
| `../infra/migration-bucket.tf` | Bucket privado e temporário do export | 21.1 |

## Export da v1 (tarefa 21.1, Req. 14.8)

### O que é lido

Tabelas do Pastoreio (`db/migrations`), só as colunas que a migração usa:

| Tabela (migration) | Colunas | Quais linhas |
|---|---|---|
| `organizations` (001) | `id`, `name`, `created_at` | as que têm workflow ou card da v1 |
| `leaders` (001, `role` em 005/006) | `id`, `organization_id`, `full_name`, `email`, `role` | todo coordenador dessas organizações e todo líder, secretário ou coordenador que aparece como `created_by` em workflow, card ou evento |
| `visitor_workflows` (037) | todas | todas, inclusive arquivadas |
| `visitor_workflow_stages` (037) | todas | todas |
| `visitor_workflow_cards` (037) | todas | todas |
| `visitor_workflow_card_events` (037) | todas | todas |

Não entram: `users` (senha, `is_admin`), sessões, telefone e grupo dos líderes, líderes que não aparecem na v1, organizações sem v1 nem nenhum outro dado do Pastoreio. `leaders.id` é o mesmo `users.id`, e o e-mail é o mesmo nas duas tabelas (o Pastoreio nunca altera e-mail).

### Formato

Um documento JSON numa linha, descrito campo a campo (com a coluna de origem) em `src/v1-export.ts`:

```text
{ schemaVersion: 1, exportedAt, source: { system, database, serverVersion, transactionReadOnly: true,
  transactionIsolation: "repeatable read" },
  counts: { organizations, users, workflows, stages, visitors, events, usersByRole, eventsByType },
  organizations[], users[], workflows[], stages[], visitors[], events[] }
```

- Os `id` são os ids da v1 e viram `legacy_id` no destino. As referências (`organizationId`, `workflowId`, `stageId`, `visitorId`, `createdBy`) também são ids da v1.
- Data e hora em UTC com microssegundos (`2026-03-04T21:15:30.250000Z`) e datas em `AAAA-MM-DD`. Campos vazios vêm como `null`.
- `counts` vem de `count(*)` no mesmo snapshot e serve para o relatório origem × destino (Req. 14.6).
- Eventos `note` trazem o texto em `note` e viram notas. `fromStageId` e `toStageId` podem apontar para etapa já excluída (a v1 não tem chave estrangeira ali); os nomes ficam em `fromStageName` e `toStageName`.

`readV1Export(caminho, sha256)` confere o SHA-256 e valida o arquivo: formato exato (campo a mais ou a menos é recusado), contagens iguais às listas, ids únicos e referências entre as listas.

### Garantias do script

- **Somente leitura**: todo o SQL roda numa transação `REPEATABLE READ READ ONLY` (o Postgres recusa qualquer escrita), com `lock_timeout` de 10 s e `statement_timeout` de 120 s. O JSON registra `transactionReadOnly` e o script não envia um export que não tenha vindo dessa transação.
- **Credenciais**: o psql roda dentro do container `pequenos-grupos-postgres`, pelo socket local, com `$POSTGRES_USER` e `$POSTGRES_DB` do próprio container (o mesmo jeito de `scripts/ec2-deploy-migrate.sh`). O script não lê o `.env` nem a senha.
- **Arquivo local**: `umask 077`, `mktemp -d` em `$TMPDIR` (padrão `/tmp`, que no Amazon Linux 2023 fica em memória) e `trap` que apaga o diretório no fim, com sucesso ou erro.
- **Envio**: `aws s3api put-object` com `--server-side-encryption AES256` (ou `aws:kms`), `--checksum-sha256` (o S3 recusa o arquivo se chegar diferente) e `--expected-bucket-owner` com a conta da instância.
- **Saída**: só uma linha no stdout, `{"ok":true,"uri":"s3://…","bytes":…,"sha256":"…","sse":"AES256"}`. O progresso vai para o stderr. Nenhum dado pessoal aparece no SSM.

### Bucket

`visitantes/infra/migration-bucket.tf` cria `pastoreio-visitantes-migracao`: privado (Block Public Access, sem ACLs), SSE-S3, sem versionamento, com expiração em 7 dias, e com uma policy que recusa acesso sem TLS e `PutObject` sem SSE. Precisa de `terraform apply`, com aprovação.

A role da EC2 (`pequenos-grupos-ec2-role`) já pode gravar nele: ela tem `s3:*` em `*` pela policy inline `automation-pequenos-grupos` (inventário em `docs/ARQUITETURA.md`). Com SSE-S3 não é preciso KMS. Se essa policy for restringida um dia, o export precisa só de `s3:PutObject` em `arn:aws:s3:::pastoreio-visitantes-migracao/migracao/*`.

Alternativa sem recurso novo: usar o `pequenos-grupos-bucket` (onde já ficam os backups) com `--bucket pequenos-grupos-bucket`. O prefixo `migracao/` não é roteado pelo CloudFront, como o `db-backups/`. O bucket é gerenciado pelo console e não ganha expiração automática, então a remoção depende só do passo manual.

### Como rodar (tarefa 21.5, só com aprovação)

Pré-requisitos:

- `visitantes/migration/src/export-v1.sh` e `export-v1.sql` no `origin/main` (a EC2 baixa os dois de lá).
- Bucket criado (`terraform -chdir=visitantes/infra apply`).
- EC2 ligada e `Online` no SSM. Ela desliga sozinha depois de 10 min sem uso, mas nunca nos primeiros 10 min depois do boot; o export leva segundos.

Na sua máquina, da raiz do repositório:

```bash
export AWS_PROFILE=pastoreio AWS_REGION=us-east-1
INSTANCE_ID=i-0e4a3b4da24b60aa2
BUCKET=$(terraform -chdir=visitantes/infra output -raw migration_export_bucket)

# 1. Ligar a EC2 (se estiver parada) e esperar ficar Online no SSM
aws ec2 start-instances --instance-ids "$INSTANCE_ID" >/dev/null
aws ec2 wait instance-running --instance-ids "$INSTANCE_ID"
aws ssm describe-instance-information --filters "Key=InstanceIds,Values=$INSTANCE_ID" \
  --query 'InstanceInformationList[0].PingStatus' --output text      # repetir até "Online"

# 2. Rodar o export. A EC2 baixa o script e o SQL do commit de origin/main para /tmp, sem mexer no
#    checkout do app (git fetch só atualiza .git), roda e apaga o diretório.
CMD_ID=$(aws ssm send-command \
  --instance-ids "$INSTANCE_ID" \
  --document-name AWS-RunShellScript \
  --comment "visitantes: export v1 somente leitura" \
  --timeout-seconds 600 \
  --parameters "commands=[
    'set -euo pipefail',
    'export HOME=/root',
    'cd /opt/pequenos-grupos',
    'git -c safe.directory=/opt/pequenos-grupos fetch --quiet origin main',
    'git -c safe.directory=/opt/pequenos-grupos rev-parse origin/main',
    'rm -rf /tmp/visitantes-export-v1 && mkdir -m 700 /tmp/visitantes-export-v1',
    'git -c safe.directory=/opt/pequenos-grupos archive origin/main visitantes/migration/src/export-v1.sh visitantes/migration/src/export-v1.sql | tar -x -C /tmp/visitantes-export-v1',
    'bash /tmp/visitantes-export-v1/visitantes/migration/src/export-v1.sh --bucket $BUCKET',
    'rm -rf /tmp/visitantes-export-v1'
  ]" \
  --query Command.CommandId --output text)

# 3. Resultado: status Success, o commit usado e a linha {"ok":true,"uri":...,"sha256":...}
aws ssm wait command-executed --command-id "$CMD_ID" --instance-id "$INSTANCE_ID" || true
aws ssm get-command-invocation --command-id "$CMD_ID" --instance-id "$INSTANCE_ID" \
  --query '{status: Status, stdout: StandardOutputContent, stderr: StandardErrorContent}'
```

Guarde a `uri` e o `sha256`: o arquivo é baixado com `aws s3 cp` e `run.ts` confere o SHA-256 com `readV1Export(caminho, sha256)` (ver "Gravação no destino"). Depois de validar a migração, apague o export (`aws s3 rm <uri>`); a expiração de 7 dias é só a rede de segurança.

Se o `git fetch` falhar na EC2 (sem acesso ao GitHub), envie os dois arquivos pelo bucket e troque as três linhas `git` por uma cópia do S3:

```bash
aws s3 cp visitantes/migration/src/export-v1.sh  "s3://$BUCKET/ferramenta/export-v1.sh"  --sse AES256
aws s3 cp visitantes/migration/src/export-v1.sql "s3://$BUCKET/ferramenta/export-v1.sql" --sse AES256
#   no send-command, no lugar das linhas git (fetch, rev-parse e archive):
#   'aws s3 cp s3://$BUCKET/ferramenta/ /tmp/visitantes-export-v1/visitantes/migration/src/ --recursive --only-show-errors',
```

### Testes locais

```bash
cd visitantes
npm run typecheck -w migration
npm test -w migration
```

- `v1-export.test.ts`: a fixture passa no esquema; campo a mais, data fora do formato, contagem errada, referência quebrada e export fora de transação somente leitura são recusados; `readV1Export` confere o SHA-256.
- `export-v1.sql.test.ts`: aplica no PGlite as migrations reais do Pastoreio (001, 005, 006 e 037 de `db/migrations`), insere dados fictícios e roda o `export-v1.sql` inteiro. Confere o escopo (organizações e pessoas), os textos com aspas, barras, quebras de linha e emoji, as datas em UTC com a sessão em `America/Sao_Paulo`, que senha e telefone de líder não saem, e que a transação do arquivo recusa escrita.
- `export-v1.sh.test.ts`: roda o script com `docker` e `aws` falsos no PATH. Confere o comando do psql, o SQL enviado, o `put-object` com SSE, checksum e dono do bucket, o arquivo temporário com permissão 600 em diretório 700, a limpeza em sucesso e em falha (psql, export não somente leitura, envio) e a saída de uma linha.

O PGlite roda uma versão do Postgres mais nova que a da produção (`postgres:15-alpine`). O SQL só usa recursos que existem desde o 9.4 (`json_build_object`, `json_agg ... ORDER BY`, `FILTER`, `to_char`).

## Gravação no destino (tarefa 21.4, Req. 14.1, 14.6 e 14.7)

`src/run.ts` lê o export baixado do S3, confere o SHA-256, valida, mapeia (`map-v1.ts`), compara com o que já existe no destino (`reconcile.ts`) e grava no Aurora DSQL como `admin`. Roda na sua máquina, a partir de `visitantes/`:

```bash
npm run migrate:v1 -w @visitantes/migration -- --file <export.json> --sha256 <hex> [opções]
```

O script empacota `run.ts` com o esbuild (`dist/run.mjs`, fora do git) e roda o resultado, como o `org:create` da API. Caminhos relativos em `--file` e `--warnings-file` valem a partir da pasta em que o `npm` foi chamado.

| Opção | O que faz |
|---|---|
| `--file <caminho>` | Export baixado com `aws s3 cp`. Obrigatório. |
| `--sha256 <hex>` | SHA-256 impresso por `export-v1.sh`. Obrigatório; arquivo diferente é recusado. |
| `--dry-run` | Lê, valida, mapeia e confere no destino. Não grava nada. |
| `--report-only` | Só o relatório origem × destino. Não grava nada. |
| `--target-org <id>` | Grava a organização da v1 numa Organização que já existe (a da tarefa 20.2). Forma curta para export com uma organização só; com várias, `--target-org <id da v1>=<id de destino>`, repetido. |
| `--warnings-file <caminho>` | Lista completa dos avisos em JSON, com permissão 600. |
| `--batch-rows <n>` | Linhas por transação, de 1 a 2.500 (padrão 2.500). |

Ambiente: `DSQL_ENDPOINT` (`terraform -chdir=infra output -raw dsql_endpoint`) e credenciais com `dsql:DbConnectAdmin` (`AWS_PROFILE=pastoreio`). Não há leitura direta do S3: o download é o `aws s3 cp` do passo a passo abaixo.

### Códigos de saída

| Código | Significado |
|---|---|
| 0 | Tudo certo: dry-run sem conflito, ou gravação/relatório sem nada faltando (ou `--help`). |
| 1 | Nada foi gravado: argumento inválido, arquivo ou SHA-256 errado, export inválido, falta de `DSQL_ENDPOINT` ou de credenciais, conflito na reconciliação, erro antes do primeiro COMMIT. |
| 2 | A gravação parou no meio (parte dos lotes já foi confirmada) ou terminou sem conseguir ler o relatório. Rodar o mesmo comando de novo completa; depois confira com `--report-only`. |
| 3 | O relatório encontrou linhas faltando no destino (lista as tabelas). |

### Como grava

- **Ordem**: as tabelas de `MAPPED_TABLES` (`organizations`, `users`, `workflows`, `stages`, `visitors`, `notes`, `visitor_events`), com as chaves estrangeiras antes de quem as usa. Uma transação nunca mistura tabelas.
- **Lotes**: cada lote é uma transação própria (`withTx` da API, que repete em conflito otimista `40001`), com até 2.500 linhas e até 8 MiB de texto. O DSQL recusa 3.001 linhas e mais de 10 MB por transação (`54000`; ver "Data Models" no design). Os bytes contam todos os valores da linha: texto em UTF-8 (ids e datas também), 8 por número e 1 por booleano. Notas e observações de 2.000 caracteres fazem o limite de bytes cortar antes do de linhas.
- **Comando**: `INSERT INTO <tabela> (<colunas do DDL>) VALUES (...), (...) ON CONFLICT (legacy_id) DO NOTHING`. As sete tabelas têm `legacy_id uuid UNIQUE` no DDL (migrations 001, 002, 006, 007, 009, 016 e 019). `tags` e `visitor_tags` não têm, mas a v1 não tem tags e nada é gravado nelas.
- **Idempotência (Req. 14.7)**: os ids são UUID v5 do id da v1 (`map-v1.ts`), então rodar de novo gera as mesmas linhas e o INSERT pula as que já existem. Depois de uma parada no meio (código 2), rodar de novo só grava o que falta. Rodar com um export mais novo grava só os registros novos; os já migrados não são atualizados.
- **Dry-run e relatório somente leitura**: cada transação abre com `BEGIN TRANSACTION READ ONLY` e qualquer comando que não seja SELECT é bloqueado antes de chegar ao banco. A leitura do destino na gravação usa a mesma conexão somente leitura.

### Organização e usuários que já existem (`reconcile.ts`)

`ON CONFLICT (legacy_id)` não cobre o `users.email_key` (único no sistema inteiro) nem o nome único de workflow ativo. Antes de gravar, o CLI lê as organizações candidatas, os usuários com os mesmos e-mails ou `legacy_id`, os workflows ativos dessas organizações e os `legacy_id` já gravados. Depois aplica estas regras:

| Situação | O que acontece |
|---|---|
| `--target-org <id>` com Organização existente sem `legacy_id` | A organização da v1 vai para ela. Nome e data dela ficam; ela recebe o `legacy_id` da v1. Nenhuma Organização nova é criada. |
| Organização com o `legacy_id` da v1 já no destino | Usada direto, com ou sem `--target-org` (se vier, tem de ser a mesma). |
| Usuário com o `legacy_id` já no destino | As referências usam o id dele. |
| E-mail já cadastrado **na organização de destino** (por exemplo, o primeiro Gestor do `create-org` com o e-mail de um coordenador da v1) | O usuário existente é reaproveitado: a conta mapeada não é criada, e Responsável, criador, autor e ator apontam para ele. Nome, perfil, situação e senha dele ficam como estão; ele recebe o `legacy_id` se não tiver. Não há 23505. |
| E-mail já cadastrado **em outra organização** | Conflito `email_in_other_org`: sai com 1 sem gravar nada. A mensagem mostra os ids e sugere `--target-org <id da v1>=<id de destino>`, sem o e-mail. |
| Workflow ativo com o mesmo nome na organização de destino | O migrado ganha o sufixo " (2)", com aviso `name_renamed`. |
| `--target-org` para organização inexistente, já ligada a outra organização da v1, ou duas organizações da v1 para o mesmo destino | Conflito: sai com 1 sem gravar nada. |

Sem `--target-org`, cada organização da v1 vira uma Organização nova. Se o Gestor criado na 20.2 tiver o e-mail de um coordenador da v1, o dry-run já acusa `email_in_other_org` e mostra o `--target-org` a usar.

### Relatório (Req. 14.6)

Depois de gravar, e com `--report-only`, o CLI conta no destino as linhas de cada tabela que têm os ids esperados, `legacy_id` preenchido e estão nas organizações de destino:

```text
tabela          origem  mapeado  inseridas agora  no destino  faltando
organizations        1        1                0           1         0
users                3        3                2           3         0
...
Destino confere: todas as linhas mapeadas estão no destino.
```

- `origem`: contagem da v1 (em `notes`, os eventos `note`; em `visitor_events`, os outros eventos);
- `mapeado`: linhas que têm de existir no destino (inclui a Organização adotada e os usuários reaproveitados);
- `inseridas agora`: só na gravação; na segunda execução fica 0;
- `no destino` e `faltando`: se faltar alguma, sai com 3 e lista as tabelas.

`origem` maior que `mapeado` em `users` é esperado (líder sem dados, e-mail repetido); os avisos dizem por quê. O dry-run mostra `já no destino` e `a gravar` no lugar das três últimas colunas, mais o número de transações. Abaixo da tabela vêm Gestores e Acolhedores, workflows arquivados e eventos por tipo.

### Privacidade e avisos

A saída só tem ids, contagens e códigos de aviso: nada de token, e-mail, telefone, nome ou texto de nota. Erros do banco aparecem com a mensagem e o SQLSTATE, sem o `detail` (que pode trazer valores). Os avisos saem resumidos por código; a lista completa (`entity`, `legacyId`, `code`, `message`) vai para `--warnings-file`, gravado com permissão 600 mesmo se o arquivo já existia.

Os convites **não** são enviados pelo `migrate:v1`. Depois de conferir, envie pelo "Reenviar convite" na tela de usuários ou com `npm run org:create -w @visitantes/api -- --resend-invite --gestor-email <e-mail>` (serve para qualquer usuário convidado).

### Passo a passo da tarefa 21.5 (só com aprovação)

Na sua máquina, em `visitantes/`, com o `uri` e o `sha256` impressos pelo export:

```bash
export AWS_PROFILE=pastoreio AWS_REGION=us-east-1
export DSQL_ENDPOINT=$(terraform -chdir=infra output -raw dsql_endpoint)
URI='s3://pastoreio-visitantes-migracao/migracao/visitantes-v1-<data>.json'   # "uri" do export
SHA256='<sha256 do export>'
TARGET_ORG='<id da Organização criada na 20.2>'   # create-org imprimiu "Organização criada: ... (id ...)"

# 1. Baixar o export para uma pasta privada fora do repositório
umask 077
WORK=$(mktemp -d)
aws s3 cp "$URI" "$WORK/export-v1.json" --only-show-errors
shasum -a 256 "$WORK/export-v1.json"   # tem de ser igual a $SHA256 (o migrate:v1 confere de novo)

# 2. Dry-run: nada é gravado. Sai com 1 se houver conflito (a mensagem diz o que fazer).
npm run migrate:v1 -w @visitantes/migration -- --file "$WORK/export-v1.json" --sha256 "$SHA256" \
  --target-org "$TARGET_ORG" --dry-run --warnings-file "$WORK/avisos.json"
jq '.warnings | group_by(.code) | map({code: .[0].code, n: length})' "$WORK/avisos.json"

# 3. Gravação (depois de conferir as contagens e os avisos). Código 2: rode o mesmo comando de novo.
npm run migrate:v1 -w @visitantes/migration -- --file "$WORK/export-v1.json" --sha256 "$SHA256" \
  --target-org "$TARGET_ORG"

# 4. Relatório, quantas vezes quiser (a Organização já tem o legacy_id, então --target-org é opcional)
npm run migrate:v1 -w @visitantes/migration -- --file "$WORK/export-v1.json" --sha256 "$SHA256" --report-only

# 5. Convites aos usuários migrados: "Reenviar convite" na tela de usuários, ou para cada e-mail
npm run org:create -w @visitantes/api -- --resend-invite --gestor-email <e-mail>

# 6. Depois de validar: apagar a cópia local e o export no S3
rm -rf "$WORK"
aws s3 rm "$URI"
```

Se o id da Organização da 20.2 não foi guardado, ele aparece numa consulta como `admin`:

```bash
PGPASSWORD=$(aws dsql generate-db-connect-admin-auth-token --hostname "$DSQL_ENDPOINT" --region us-east-1) \
  psql "host=$DSQL_ENDPOINT dbname=postgres user=admin sslmode=require" \
  -c "SELECT id, name, legacy_id, created_at FROM organizations ORDER BY created_at"
```

Na mesma conexão, `SELECT email FROM users WHERE legacy_id IS NOT NULL AND status = 'invited'` lista quem precisa do convite. Não cole o resultado em chat, ticket ou log.

### Testes

`run.test.ts` roda no PGlite com as migrations reais da API (`api/src/test/db.ts`), pela conexão de superusuário (como o `admin` do DSQL). Nada chama a AWS.

- Lotes e INSERT (puros): corte por linhas e por bytes, bytes em UTF-8, `INSERT ... VALUES ... ON CONFLICT (legacy_id) DO NOTHING`.
- `reconcileWithExisting` (puro): destino vazio, `--target-org` com Gestor do mesmo e-mail, organização já adotada, e-mail em outra organização, conflitos de `--target-org` e nome de workflow repetido.
- CLI no PGlite: fixture e export com duas organizações gravados duas vezes (a segunda insere 0 e as contagens não mudam); lotes de 7 linhas em várias transações por tabela, na ordem das chaves estrangeiras; limite de bytes cortando notas de 2.000 caracteres; dry-run sem escrita e conexão somente leitura; `--target-org` com Gestor do mesmo e-mail de uma coordenadora (reaproveitado, sem 23505); mesmo e-mail em outra organização (recusa sem gravar nada); `--report-only` acusando uma linha apagada (código 3) e a gravação seguinte completando; parada no meio (código 2) e execução seguinte sem duplicar; saída sem dados pessoais e `--warnings-file` com permissão 600; argumentos inválidos.
- Script `migrate:v1`: empacotado como o Operador roda, sem `DSQL_ENDPOINT` sai com 1; SHA-256 errado também.
