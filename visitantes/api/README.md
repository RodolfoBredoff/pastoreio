# @visitantes/api

API_Visitantes: a Lambda atrás do API Gateway HTTP API, gravando no Aurora DSQL. Os comandos abaixo rodam a partir de `visitantes/`.

| Script | O que faz |
|---|---|
| `npm run typecheck -w @visitantes/api` | `tsc` sem emitir arquivos |
| `npm test -w @visitantes/api` | Testes (vitest, PGlite e a caixa de e-mail de teste; nada chama a AWS) |
| `npm run build -w @visitantes/api` | Pacote da Lambda em `dist/handler.mjs` |
| `npm run db:migrate -w @visitantes/api` | Migrations no cluster (ver o cabeçalho de `src/db/migrate.ts`) |
| `npm run db:validate-api -w @visitantes/api` | Valida no cluster real o SQL e a concorrência da API, com dados de rascunho apagados no fim (ver o cabeçalho de `src/db/validate-api-sql.ts`) |
| `npm run org:create -w @visitantes/api -- ...` | Cria uma Organização e o primeiro Gestor (`src/cli/create-org.ts`) |
| `npm run org:cleanup -w @visitantes/api -- --org <uuid> --confirm-name "__smoke__<id>" [--dry-run]` | Apaga todas as linhas de uma Organização de teste do smoke test; recusa qualquer nome que não comece com `__smoke__` (ver o cabeçalho de `src/cli/cleanup-org.ts`) |

## create-org (Req. 2.1)

Ferramenta do Operador_Plataforma. Conecta como `admin` do DSQL (o `app_user` da Lambda só lê `organizations`) e, numa transação:

1. recusa o comando se já existe usuário com o mesmo `email_key`, em qualquer organização;
2. grava a Organização;
3. grava o Gestor com `role = gestor`, `status = invited` e sem senha;
4. emite o convite (7 dias, uso único; o banco guarda só o hash do token).

Depois do COMMIT, envia o convite pelo SES. O script empacota o CLI com o esbuild em `dist/cli/create-org.mjs` e roda esse arquivo, porque o Node não resolve os imports sem extensão do pacote `shared`.

```sh
npm run org:create -w @visitantes/api -- --name "Igreja da Paz" --gestor-name "Ana Souza" --gestor-email ana@igrejadapaz.org
npm run org:create -w @visitantes/api -- --resend-invite --gestor-email ana@igrejadapaz.org
```

| Opção | Efeito |
|---|---|
| `--name`, `--gestor-name`, `--gestor-email` | Dados da criação, validados com `organizationCreateSchema` do `shared` |
| `--resend-invite` | Emite um convite novo para um usuário `invited` (o link anterior deixa de valer) e envia de novo |
| `--origin <url>` | Origem do portal no link. Padrão: `ALLOWED_ORIGIN` ou `https://visitantes.skillia.click` |
| `--print-link` | Mostra o link na tela, com um aviso. O link dá acesso à conta: entregue só à pessoa, por canal privado |
| `--dry-run` | Valida, conecta e só lê (e-mail já cadastrado, nomes repetidos, convidado do reenvio). Não grava nem envia |

Códigos de saída:

- `0`: tudo certo.
- `1`: nada foi gravado. Pode ser argumento inválido, e-mail já cadastrado, usuário não encontrado ou não convidado, falta de `DSQL_ENDPOINT` ou de credenciais, ou erro do banco.
- `2`: a Organização e o Gestor (ou o convite novo) foram gravados, mas o e-mail não foi enviado. A saída mostra o comando `--resend-invite`.

A saída mostra os ids da Organização e do Gestor. O token e o link só aparecem com `--print-link`.

Duas organizações podem ter o mesmo nome. A tabela não tem `UNIQUE` no nome, e igrejas diferentes podem se chamar igual. O CLI cria a segunda e mostra um aviso com o id da que já existia. Repetir o comando por engano não duplica nada, porque o e-mail do Gestor já estará cadastrado.

### Primeira execução (tarefa 20.2, só com aprovação do usuário)

Pré-requisitos:

- migrations aplicadas;
- o perfil `pastoreio` com `dsql:DbConnectAdmin` no cluster e `ses:SendEmail` na identidade `skillia.click`;
- DKIM do SES verificado.

```sh
cd visitantes
aws sso login --profile pastoreio
export AWS_PROFILE=pastoreio
export DSQL_ENDPOINT="$(terraform -chdir=infra output -raw dsql_endpoint)"
export SES_FROM_ADDRESS=nao-responder@skillia.click   # opcional: é o padrão

# 1. Conferir sem gravar
npm run org:create -w @visitantes/api -- --dry-run --name "<igreja>" --gestor-name "<nome>" --gestor-email <e-mail>
# 2. Criar e enviar o convite
npm run org:create -w @visitantes/api -- --name "<igreja>" --gestor-name "<nome>" --gestor-email <e-mail>
```

O SES é chamado na região do cluster (`us-east-1`), com as credenciais do perfil. Se a conta ainda estiver no sandbox (`aws sesv2 get-account --profile pastoreio --region us-east-1 --query ProductionAccessEnabled`), o SES só entrega a destinatários verificados. Os outros envios falham e o comando sai com 2. Nesse caso há duas saídas:

- verificar o e-mail do Gestor no SES e rodar `--resend-invite`;
- rodar `--resend-invite --print-link` e entregar o link à pessoa por um canal privado.

O link vale por 7 dias.
