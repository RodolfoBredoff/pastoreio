# Sistema_Visitantes

Portal estático (`web`), API serverless (`api`), funções puras compartilhadas (`shared`) e ferramenta de migração da v1 (`migration`), com a infraestrutura em `infra/` (Terraform). Os comandos abaixo rodam a partir desta pasta, com Node 24.

| Comando | O que faz |
|---|---|
| `npm ci` | Instala as dependências dos quatro workspaces (lockfile próprio, separado do Pastoreio) |
| `npm run typecheck` | `tsc` em todos os workspaces |
| `npm test` | `vitest run` em todos os workspaces |
| `npm run build` | Lambda em `api/dist/handler.mjs` e portal em `web/dist/` |
| `node --test infra/functions/spa-fallback.test.mjs` | Testes da CloudFront Function |
| `node web/scripts/check-layout.mjs <url> [opções]` | Conferência opcional de layout num Chrome de verdade (ver abaixo) |

Mais detalhes em `api/README.md` e `infra/README.md`.

### Conferência de layout (opcional)

O jsdom dos testes não calcula layout. `web/scripts/check-layout.mjs` abre o portal no Chrome com o Puppeteer, a 360×740 com emulação de celular e a 1366×768, e reprova se a página rolar na horizontal (`scrollWidth` maior que a janela), se um diálogo sair da janela, se o menu inferior não aparecer abaixo de 1024 px ou se o console tiver erro de JavaScript ou violação de CSP. Não roda no `npm test` nem no CI, e o Puppeteer não é dependência do repositório:

```sh
cd "$(mktemp -d)" && npm i puppeteer
CHECK_LAYOUT_EMAIL=... CHECK_LAYOUT_PASSWORD=... \
  node <repo>/visitantes/web/scripts/check-layout.mjs https://visitantes.skillia.click \
  --path / --path /relatorios --open "Novo visitante" --shots ./capturas
```

Sem as variáveis de login, confere só as páginas públicas (padrão: `/login`). As opções estão no cabeçalho do script. Use uma conta de teste: o script só abre páginas e diálogos (e fecha com Esc), mas o login cria uma sessão e atualiza o último acesso da conta.

## Deploy

O CI/CD fica em `.github/workflows/visitantes.yml` e só roda quando um push ou PR mexe em `visitantes/**` ou no próprio workflow. Também pode ser disparado à mão (`workflow_dispatch`), mas aí só roda os checks.

| Evento | Jobs |
|---|---|
| Push em qualquer branch, PR, disparo manual | `check` |
| Push no `main` | `check`, depois `migrate`, depois `deploy` |

### O que cada job faz

1. **`check`**: gitleaks, `npm ci`, typecheck, testes, build e testes da CloudFront Function. No push para o `main`, guarda `api/dist/handler.mjs` e `web/dist/` como artifacts (7 dias). O deploy publica esses arquivos, sem rebuild, então o que vai ao ar é exatamente o que foi testado.
2. **`migrate`**: assume `visitantes-github-migrate-role` e roda `npm run db:migrate -w @visitantes/api` com `DSQL_ENDPOINT`. Pula o que já está em `schema_migrations`. Roda com o código antigo ainda no ar, por isso as migrations só podem acrescentar (ver o cabeçalho de `api/src/db/migrate.ts`).
3. **`deploy`**: assume `visitantes-github-deploy-role` e, nesta ordem:
   1. atualiza o código da Lambda (`handler.mjs` na raiz do zip), confere que o `CodeSha256` devolvido é o do zip enviado e espera a função ficar `Active`/`Successful`;
   2. envia o portal ao S3 (ver "Cache e ordem do envio");
   3. invalida no CloudFront `/` e os arquivos sem hash (`/index.html`, `/favicon.svg`...) e espera a invalidação terminar;
   4. roda o smoke test em `VISITANTES_SITE_URL`, repetindo por até 1 minuto: `GET /api/health` responde 200 com `{"ok":true}`, `GET /api/me` sem cookie responde 401, `GET /` responde 200 `text/html` e o primeiro `/assets/*.js` citado no `index.html` responde 200 como JavaScript.

`migrate` e `deploy` usam o grupo de concorrência `visitantes-deploy`, sem cancelar o que está rodando. Execuções no `main` também ficam em fila pelo grupo do workflow. Se chegarem vários pushes durante um deploy, só o mais novo dos pendentes roda (ele contém os anteriores). Em branches e PRs, um push novo cancela a execução anterior.

### Cache e ordem do envio

| Arquivos | `Cache-Control` | Ordem |
|---|---|---|
| `assets/*` (nome com hash do conteúdo) | `public, max-age=31536000, immutable` | 1º |
| Outros arquivos sem hash (`favicon.svg` e o resto de `web/public`) | `no-cache` | 2º |
| `index.html` | `no-cache`, `Content-Type: text/html; charset=utf-8` | 3º |
| Limpeza da raiz (`sync --delete`, sem `assets/` e sem `index.html`) | | 4º |

O `index.html` vai por último para que nenhum navegador receba uma página que aponta para assets que ainda não chegaram ao bucket. Com `no-cache`, o navegador confere o `index.html` a cada carga (resposta 304 quando não mudou). O CloudFront, com `Managed-CachingOptimized`, guarda por no máximo 1 segundo, e a invalidação cobre o que já estava nas bordas. Todas as rotas da SPA usam o mesmo `/index.html`, porque a CloudFront Function reescreve o caminho antes do cache.

**Assets antigos ficam no bucket.** O `--delete` nunca roda em `assets/`. O Vite divide o portal em arquivos por página, carregados sob demanda. Uma aba aberta antes do deploy continua com o `index.html` anterior e, ao trocar de página, pede arquivos da versão anterior. Se eles fossem apagados, a página falharia até o usuário recarregar. O custo é pequeno (o build inteiro tem cerca de 1 MB). Para limpar à mão, apague em `assets/` só objetos bem mais antigos que o último deploy.

### Varredura de segredos (gitleaks)

O job `check` baixa o gitleaks 8.30.1 da release oficial, confere o sha256 fixado no workflow e varre todos os commits do `HEAD` que tocaram `visitantes/` ou o workflow (`gitleaks git --log-opts="... HEAD -- visitantes .github/workflows/visitantes.yml"`). O resto do repositório fica de fora porque o histórico do Pastoreio tem achados antigos que não são deste sistema.

- Configuração: `visitantes/.gitleaks.toml`, com as regras padrão e uma exceção só para valores falsos exatos em arquivos de teste.
- Achados aparecem como anotações com arquivo, linha, regra e fingerprint, sem o valor (o repositório é público).
- Segredo de verdade: trocar o segredo primeiro. Apagar do código não basta, porque ele continua no histórico.
- Falso positivo: comentário `gitleaks:allow` na linha, o valor exato na exceção de `visitantes/.gitleaks.toml` ou o fingerprint mostrado na anotação em `.gitleaksignore`, na raiz do repositório.

Por que não o `gitleaks/gitleaks-action`: ele é gratuito só para repositórios de conta pessoal (com organização exige licença), varre o intervalo de commits do evento em todos os caminhos (o que pegaria o Pastoreio) e roda código de terceiros com o token do workflow. O binário fixado por versão e checksum não tem essas dependências.

### Variáveis do repositório

Nenhum segredo: as credenciais vêm do OIDC. Os valores abaixo não são secretos (o repositório já mostra a conta e os nomes no Terraform). Os jobs `migrate` e `deploy` param no primeiro passo com uma mensagem se alguma variável faltar.

| Variável | Valor | Usada em |
|---|---|---|
| `VISITANTES_AWS_ACCOUNT_ID` | `697697503238` | `allowed-account-ids` dos dois jobs |
| `VISITANTES_MIGRATE_ROLE_ARN` | `arn:aws:iam::697697503238:role/visitantes-github-migrate-role` | `migrate` |
| `VISITANTES_DSQL_ENDPOINT` | `terraform output -raw dsql_endpoint` | `migrate` |
| `VISITANTES_DEPLOY_ROLE_ARN` | `arn:aws:iam::697697503238:role/visitantes-github-deploy-role` | `deploy` |
| `VISITANTES_LAMBDA_FUNCTION` | `visitantes-api` | `deploy` |
| `VISITANTES_WEB_BUCKET` | `pastoreio-visitantes-web` | `deploy` |
| `VISITANTES_CLOUDFRONT_DISTRIBUTION_ID` | `terraform output -raw cloudfront_distribution_id` | `deploy` |
| `VISITANTES_SITE_URL` | `https://visitantes.skillia.click` | smoke test |

Para criar, a partir desta pasta e depois do `terraform apply` da role de migrations:

```sh
R=RodolfoBredoff/pastoreio
gh variable set VISITANTES_AWS_ACCOUNT_ID             -R "$R" --body "697697503238"
gh variable set VISITANTES_MIGRATE_ROLE_ARN           -R "$R" --body "$(terraform -chdir=infra output -raw github_migrate_role_arn)"
gh variable set VISITANTES_DSQL_ENDPOINT              -R "$R" --body "$(terraform -chdir=infra output -raw dsql_endpoint)"
gh variable set VISITANTES_DEPLOY_ROLE_ARN            -R "$R" --body "$(terraform -chdir=infra output -raw github_deploy_role_arn)"
gh variable set VISITANTES_LAMBDA_FUNCTION            -R "$R" --body "$(terraform -chdir=infra output -raw lambda_function_name)"
gh variable set VISITANTES_WEB_BUCKET                 -R "$R" --body "$(terraform -chdir=infra output -raw web_bucket_name)"
gh variable set VISITANTES_CLOUDFRONT_DISTRIBUTION_ID -R "$R" --body "$(terraform -chdir=infra output -raw cloudfront_distribution_id)"
gh variable set VISITANTES_SITE_URL                   -R "$R" --body "$(terraform -chdir=infra output -raw site_url)"
gh variable list -R "$R"
```

### Roles da AWS

| Role | Job | Permissões |
|---|---|---|
| `visitantes-github-migrate-role` (`infra/iam-migrate.tf`) | `migrate` | `dsql:DbConnectAdmin` no cluster |
| `visitantes-github-deploy-role` (`infra/iam-deploy.tf`) | `deploy` | S3 `ListBucket`/`GetObject`/`PutObject`/`DeleteObject` no bucket do portal; CloudFront `CreateInvalidation`/`GetInvalidation` na distribuição; Lambda `UpdateFunctionCode`/`GetFunction`/`GetFunctionConfiguration` na função |

As duas só aceitam o claim `sub` `repo:RodolfoBredoff/pastoreio:ref:refs/heads/main`. Por isso os jobs não usam `environment:`: ele troca o `sub` para `repo:...:environment:<nome>` e a AWS recusa. Para usar um environment com aprovação manual, a confiança das duas roles precisa mudar antes.

### Se o deploy falhar

- **`check`**: nada foi publicado.
- **`migrate`**: a Lambda e o portal não mudaram. Cada migration roda na sua transação, então as anteriores à que falhou ficam aplicadas. Corrija e faça um novo push.
- **`deploy`**: dependendo do passo, a Lambda nova ou o portal novo já podem estar no ar. Para voltar, faça `git revert` e push (as migrations não voltam: elas só acrescentam). Dentro de 7 dias, também dá para rodar de novo só o job `deploy` de uma execução anterior que deu certo ("Re-run jobs"), que publica os artifacts dela.

### Primeiro deploy

1. `terraform apply` da role de migrations (`infra/`, plano `tfplan-migrate`), com aprovação.
2. Criar as variáveis acima.
3. Push no `main`. Esse push também mexe em arquivos do Pastoreio fora de `visitantes/**` e `.kiro/**` (tarefa 1.2), então o `deploy-aws.yml` do Pastoreio roda junto.
