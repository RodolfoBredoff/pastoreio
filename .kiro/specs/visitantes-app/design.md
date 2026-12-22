# Design Document

## Overview

O módulo Visitantes sai do Pastoreio e vira um sistema próprio, o **Sistema_Visitantes**, publicado em `visitantes.skillia.click`. Ele tem duas partes:

- **Portal_Visitantes**: SPA estática (Vite + React + TypeScript + Tailwind) em S3, servida pelo CloudFront.
- **API_Visitantes**: uma Lambda Node.js atrás de API Gateway HTTP API, gravando em um cluster **Aurora DSQL** (Postgres serverless, sem servidor ligado).

O mesmo CloudFront serve o portal (`/*`) e a API (`/api/*`). Assim o navegador fala com uma única origem: sem CORS, com cookie de sessão `__Host-` e sem depender da EC2 do Pastoreio.

O código fica na pasta `visitantes/` deste repositório, com `package.json`, lockfile, testes e workflow de CI próprios. O Pastoreio passa a ignorar essa pasta no build, no Docker e no deploy. Se for preciso, ela pode virar um repositório separado depois (`git subtree split`).

### Decisões principais

| Decisão | Escolha | Alternativas consideradas e motivo |
|---|---|---|
| Hospedagem estática | S3 + CloudFront (mesma conta AWS, Terraform) | GitHub Pages e Cloudflare Pages são gratuitos, mas colocam o portal em outra origem: exigem CORS e cookies entre sites e dividem a infraestrutura. O CloudFront cabe na faixa gratuita (1 TB e 10 milhões de requisições por mês). |
| Banco de dados | Aurora DSQL, região us-east-1, um único cluster | **Aurora Serverless v2 com 0 ACU** pausa sozinho, mas demora cerca de 15 s para voltar e exige VPC (Lambda em VPC, NAT ou endpoints pagos). **DynamoDB** é barato, mas dificulta os relatórios agregados e os filtros combinados. O DSQL não tem partida a frio, cobra por uso e tem faixa gratuita de 100 mil DPUs e 1 GB por mês ([preços](https://aws.amazon.com/rds/aurora/dsql/pricing/)). Desde 08/2026 aceita chaves estrangeiras ([anúncio](https://aws.amazon.com/about-aws/whats-new/2026/08/aurora-dsql-foreign-key-constraints/)). |
| Limites do DSQL que afetam o design | Máximo de 3.000 linhas alteradas e 10 MiB por transação, transação de até 5 min, concorrência otimista, um DDL por transação, `CREATE INDEX ASYNC` ([cotas](https://docs.aws.amazon.com/aurora-dsql/latest/userguide/CHAP_quotas.html)) | Importação em lotes com publicação atômica (ver Importação), tentativa repetida em conflito otimista, migrations com um comando DDL por transação. |
| Autenticação | Própria: e-mail e senha, hash `scrypt` (`node:crypto`), sessão opaca em cookie `__Host-vs` HttpOnly, Secure, SameSite=Strict | O **Cognito** não atende literalmente os requisitos 3.3 (bloqueio de 15 min) e 3.9 (expiração por 7 dias de inatividade), e convite e senha temporária funcionam de outro jeito. A solução própria fica pequena, sem dependência nativa, e a lógica é toda pura e testável. |
| E-mail | Amazon SES (SESv2), remetente `nao-responder@skillia.click` | Pré-requisito: domínio verificado no SES e conta fora do sandbox. |
| Backend | Uma Lambda (`nodejs24.x`, arm64, 512 MB) com roteador interno | Uma Lambda por rota multiplica partidas a frio e configuração sem ganho neste volume. |
| Regras de negócio | Pacote `visitantes/shared` com funções puras (validação, permissões, classificação de importação, relatórios), usado pela API e pelo portal | O portal mostra a prévia da importação com a mesma regra que a API aplica de novo. |
| Relatórios | A API carrega os dados do escopo e calcula com `computeReport()`, função pura do `shared` | SQL agregado no DSQL seria mais difícil de testar. No volume esperado (milhares de visitantes) o cálculo em memória leva poucos milissegundos. |
| Dependências | Versões exatas fixadas, lockfile próprio em `visitantes/` | Evita mexer no lockfile do Pastoreio, que já deu problema antes. |

### Custo estimado

No volume atual (algumas centenas de visitantes, poucos usuários), cada item cai na faixa gratuita ou custa centavos: DSQL (100 mil DPUs e 1 GB grátis), Lambda (1 milhão de requisições grátis), API Gateway HTTP (US$ 1,00 por milhão), CloudFront (faixa gratuita), S3 (centavos), SES (US$ 0,10 por mil e-mails) e AWS Backup (armazenamento de poucos MB). A expectativa é ficar abaixo de US$ 1 por mês. Confirmar no Cost Explorer depois do primeiro mês.

## Architecture

```mermaid
flowchart LR
  U[Navegador<br/>Gestor / Acolhedor] -->|HTTPS| CF[CloudFront<br/>visitantes.skillia.click]
  CF -->|"/* (CloudFront Function: rota SPA → /index.html)"| S3[(S3 privado<br/>Portal_Visitantes)]
  CF -->|"/api/* + cabeçalho secreto X-Origin-Verify"| APIGW[API Gateway<br/>HTTP API]
  APIGW --> L[Lambda API_Visitantes<br/>roteador + regras]
  L -->|IAM auth token| DSQL[(Aurora DSQL)]
  L --> SES[Amazon SES<br/>convites e redefinição]
  L --> SSM[SSM Parameter Store<br/>segredos]
  BK[AWS Backup<br/>diário, 35 dias] --> DSQL
  subgraph Migração única
    EC2[(Postgres do Pastoreio<br/>EC2)] -->|export somente leitura via SSM| S3M[(S3 privado<br/>export criptografado)]
    S3M --> MIG[Ferramenta_Migração<br/>script Node local]
    MIG --> DSQL
  end
```

### Fluxo de uma requisição autenticada

```mermaid
sequenceDiagram
  participant P as Portal
  participant CF as CloudFront
  participant L as Lambda
  participant DB as DSQL
  P->>CF: POST /api/visitors/:id/move (cookie __Host-vs, Origin)
  CF->>L: + X-Origin-Verify (segredo)
  L->>L: originGuard (segredo + Origin)
  L->>DB: busca sessão pelo hash do token
  L->>L: sessão válida? usuário ativo? (sessionIsValid)
  L->>DB: carrega visitante da organização do usuário
  L->>L: authorize(ator, "visitor.move", visitante)
  L->>DB: transação: atualiza etapa + evento (repete em conflito otimista)
  L-->>P: 200 visitante atualizado
```

### Estrutura de pastas

```
visitantes/
  package.json            # npm workspaces: shared, api, web, migration
  package-lock.json
  shared/src/             # funções puras (sem I/O)
    validation.ts phone.ts whatsapp.ts names.ts dates.ts
    policy.ts movement.ts overdue.ts board-filter.ts history.ts
    import/headers.ts import/classify.ts import/select.ts
    reports/compute.ts reports/periods.ts
    auth/throttle.ts auth/tokens.ts
  api/src/
    handler.ts router.ts http.ts errors.ts log.ts
    db/client.ts db/retry.ts db/migrate.ts db/migrations/*.sql
    auth/password.ts auth/session.ts auth/origin-guard.ts
    repos/*.ts            # SQL por entidade, sempre com organization_id
    routes/*.ts           # auth, users, workflows, stages, visitors, notes, tags, imports, reports
    mail/ses.ts mail/templates.ts
  web/src/
    main.tsx router.tsx api-client.ts auth-context.tsx
    pages/ (Login, Convite, EsqueciSenha, RedefinirSenha, Quadro, Relatorios, Importar, Usuarios, Tags)
    components/ (board, visitor-dialog, config-dialog, history, charts, ui/*)
  migration/src/          # export-v1.sh, map-v1.ts (puro), run.ts
  infra/                  # Terraform
.github/workflows/visitantes.yml   # paths: visitantes/**
```

O Pastoreio precisa ignorar a pasta nova: `tsconfig.json` (exclude `visitantes`), `.dockerignore`, `.eslintrc.json` (ignorePatterns) e `deploy-aws.yml` (`paths-ignore: ['visitantes/**', '.kiro/**']`). Assim, mudanças só no sistema de visitantes não reconstroem nem ligam a EC2.

## Components and Interfaces

### Infraestrutura (Terraform em `visitantes/infra`)

- **ACM** (us-east-1): certificado de `visitantes.skillia.click`, validado por DNS na zona Route53 existente.
- **S3** `pastoreio-visitantes-web`: privado, com acesso só pelo CloudFront (OAC), criptografia SSE-S3 e versionamento.
- **CloudFront**:
  - Comportamento padrão vai para o S3, com uma CloudFront Function no viewer-request que reescreve caminhos sem extensão para `/index.html` (fallback da SPA sem afetar os 404 da API).
  - `/api/*` vai para o API Gateway sem cache (`CachingDisabled`), com a origin request policy `AllViewerExceptHostHeader` e o cabeçalho personalizado `X-Origin-Verify`.
  - Response headers policy com HSTS, CSP restrita (`default-src 'self'`, `connect-src 'self'`, `img-src 'self' data:`), `X-Frame-Options: DENY` e `Referrer-Policy: same-origin`.
- **Route53**: registro alias A/AAAA `visitantes.skillia.click` apontando para o CloudFront.
- **API Gateway HTTP API**: rota `ANY /api/{proxy+}` integrada à Lambda (payload 2.0) e limite de estágio de 20 rps com rajada de 40.
- **Lambda** `visitantes-api`: `nodejs24.x`, arm64, 512 MB, timeout de 29 s (abaixo dos 30 s do API Gateway), logs no CloudWatch com retenção de 30 dias. A role IAM só tem permissão para `dsql:DbConnect` no cluster, `ses:SendEmail` na identidade, `ssm:GetParameter` nos parâmetros `/visitantes/*` e escrita de logs.
- **Aurora DSQL**: um cluster de região única, com proteção contra exclusão. A Lambda conecta com o papel de banco `app_user`, ligado à role IAM (`AWS IAM GRANT`). O papel `admin` só é usado pelas migrations e pela Ferramenta_Migração.
- **AWS Backup**: plano diário com retenção de 35 dias para o cluster DSQL.
- **SSM Parameter Store** (SecureString): `/visitantes/origin-verify-secret` e `/visitantes/session-pepper`.
- **GitHub OIDC**: role de deploy restrita a enviar arquivos ao bucket, invalidar o CloudFront e atualizar o código da Lambda.

### CI/CD (`.github/workflows/visitantes.yml`)

1. Roda quando um push ou PR altera `visitantes/**`.
2. Executa `npm ci`, `tsc`, `vitest run` (unitários, propriedades e integração com PGlite) e o build do portal e da Lambda (esbuild).
3. Só no push para `main`: aplica as migrations pendentes do DSQL (`api/src/db/migrate.ts`), atualiza a Lambda, envia os arquivos ao S3 (`index.html` com `no-cache`, assets com hash `immutable`), invalida `/index.html` e roda um smoke test (`GET /api/health` responde 200 e `GET /api/me` sem cookie responde 401).

### API_Visitantes

#### Pipeline de cada requisição

1. `originGuard(headers, config)`: exige `X-Origin-Verify` igual ao segredo. Em métodos que alteram dados, exige também `Origin` igual a `https://visitantes.skillia.click`. Se falhar, responde 403 sem corpo detalhado. (Req. 1.5)
2. O roteador resolve a rota. Rotas públicas: `POST /api/auth/login`, `POST /api/auth/forgot`, `POST /api/auth/reset`, `POST /api/auth/accept-invite`, `GET /api/health`. As demais exigem sessão. (Req. 16.1)
3. `authenticate()`: lê o cookie, calcula SHA-256(token + pepper) e busca a sessão. Valida com `sessionIsValid()`, confere se o usuário está ativo e atualiza `last_seen_at` no máximo a cada 10 min.
4. Validação de entrada com esquemas `zod` do `shared`. Erros viram 422 com mensagem em português. (Req. 16.2)
5. Carga do recurso sempre filtrada por `organization_id` do ator. Depois, `authorize(actor, action, resource)` do `shared/policy.ts`.
6. Escrita em `withTx()`, que repete até 3 vezes em conflito otimista (SQLSTATE `40001`; o DSQL põe `OC000` ou `OC001` só na mensagem), com espera aleatória de 20 a 200 ms.
7. Resposta JSON. Erros não previstos viram 500 com mensagem genérica, e o log passa por `redact()`. (Req. 16.3)

#### Endpoints

| Método e rota | Perfil | Descrição | Requisitos |
|---|---|---|---|
| `POST /api/auth/login` | público | `{email, password}` gera cookie de sessão | 3.1–3.3, 3.10 |
| `POST /api/auth/logout` | autenticado | encerra a sessão atual | 3.1 |
| `POST /api/auth/accept-invite` | público | `{token, password}` define a senha, ativa a conta e abre sessão | 3.4, 3.5, 3.8 |
| `POST /api/auth/forgot` | público | `{email}`; sempre responde 202 (não revela se o e-mail existe) | 3.6 |
| `POST /api/auth/reset` | público | `{token, password}` | 3.6, 3.8 |
| `GET /api/me` | autenticado | usuário, perfil e organização | 9.10 |
| `GET/POST /api/users` | Gestor | lista e cria (envia convite) | 4.1, 4.2, 4.7 |
| `PATCH/DELETE /api/users/:id` | Gestor | edita nome, telefone, perfil e status (ativo ou desativado); remove | 4.3–4.6 |
| `POST /api/users/:id/invite` | Gestor | reenvia o convite | 4.8 |
| `GET /api/users/assignable` | Gestor | usuários ativos que podem ser Responsável | 6.8 |
| `GET/POST /api/workflows` | GET todos, POST Gestor | lista ou cria (`useTemplate`) | 5.1–5.3, 5.13 |
| `PATCH/DELETE /api/workflows/:id` | Gestor | renomeia; exclui ou arquiva | 5.3, 5.11, 5.12 |
| `POST /api/workflows/:id/stages` | Gestor | cria etapa | 5.4, 5.6, 5.7 |
| `PATCH/DELETE /api/workflows/:id/stages/:stageId` | Gestor | edita; exclui com `?move_to=` | 5.5–5.7, 5.9, 5.10 |
| `PUT /api/workflows/:id/stages/order` | Gestor | `{stage_ids}` | 5.8 |
| `GET /api/workflows/:id/board` | todos | etapas e visitantes do escopo | 9.1, 9.2, 10.1, 10.2 |
| `POST /api/workflows/:id/visitors` | todos | cria visitante | 6.1–6.10 |
| `GET/PATCH/DELETE /api/visitors/:id` | escopo e política | detalhe com notas e eventos; edita; exclui (só Gestor) | 9.3–9.9, 11.6 |
| `POST /api/visitors/:id/move` | escopo | `{stage_id}` | 10.5, 10.7 |
| `POST /api/visitors/:id/notes` | escopo | `{body, is_contact, channel?}` | 11.1, 11.2 |
| `PATCH /api/notes/:id` | autor | edita texto ou marcação de contato | 11.3, 11.4 |
| `GET/POST /api/tags`, `PATCH/DELETE /api/tags/:id` | GET todos, demais Gestor | catálogo de tags | 8.1–8.4, 8.7 |
| `POST /api/imports/preview` | Gestor | `{workflow_id, rows[]}` gera a classificação, consultando os duplicados no banco | 12.6–12.8 |
| `POST /api/imports` | Gestor | `{workflow_id, stage_id, responsible_id?, tag_ids[], include_duplicates, rows[]}` | 12.9–12.15 |
| `GET /api/reports` | todos (escopo por perfil) | `workflow_id?, tag_ids?, from, to, preset, responsible_id?` | 13.1–13.18 |
| `GET /api/health` | público | `{ok:true}` sem tocar no banco | 1.3 |

### Pacote `shared` (funções puras)

```ts
// phone.ts / whatsapp.ts
normalizePhone(raw: string): string                 // só dígitos
isValidPhone(digits: string): boolean               // 10..13 dígitos
whatsappLink(digits: string): string                // 10–11 → 55+dígitos; 12–13 → dígitos

// names.ts
nameKey(name: string): string                       // trim, espaços colapsados, minúsculas (locale pt-BR)
cleanName(name: string, max: number): string

// dates.ts
todayInSaoPaulo(now: Date): string                  // 'AAAA-MM-DD' via Intl, America/Sao_Paulo

// policy.ts
type Role = 'gestor' | 'acolhedor';
type Actor = { userId: string; orgId: string; role: Role };
type VisitorRef = { orgId: string; responsibleId: string | null; createdBy: string | null };
type Action = 'visitor.read' | 'visitor.move' | 'visitor.annotate' | 'visitor.edit'
  | 'visitor.changeResponsible' | 'visitor.delete' | 'workflow.configure' | 'tag.manage'
  | 'user.manage' | 'import.run' | 'note.edit' | 'report.filterByResponsible';
type Decision = 'allow' | 'not_found' | 'forbidden';
authorize(actor: Actor, action: Action, resource?: VisitorRef | NoteRef | { orgId: string }): Decision
resolveResponsible(actor: Actor, requested: string | null | undefined): string | null

// users.ts
canChangeUser(org: UserSummary[], change: UserChange): boolean   // nunca deixa a org sem Gestor ativo

// auth/throttle.ts
type ThrottleState = { failures: number[] /* epoch ms */, blockedUntil: number | null };
registerAttempt(state: ThrottleState, now: number, success: boolean): ThrottleState
isBlocked(state: ThrottleState, now: number): boolean

// auth/tokens.ts
tokenIsValid(t: { createdAt: number; usedAt: number | null; kind: 'invite' | 'reset' }, now: number): boolean
sessionIsValid(s: { lastSeenAt: number; revokedAt: number | null }, now: number): boolean

// movement.ts / overdue.ts
movementStatus(from: { position: number }, to: { position: number; kind: StageKind }): MovementStatus
isOverdue(stage: { kind: StageKind; expectedDays: number | null }, enteredAt: Date, now: Date): boolean
validateOrder(currentIds: string[], proposed: unknown): string[] | null

// board-filter.ts / history.ts
filterBoard(cards: BoardCard[], f: BoardFilter, now: Date): BoardCard[]
mergeHistory(notes: Note[], events: VisitorEvent[]): HistoryItem[]   // ordem decrescente de data, desempate por id

// import/*
mapHeaders(header: string[]): { columns: Record<'nome'|'telefone'|'endereco', number | undefined>; missing: string[] }
classifyRows(rows: RawRow[], existingPhones: Set<string>): ClassifiedRow[]  // 'valid' | 'invalid' | 'duplicate'
selectForImport(rows: ClassifiedRow[], includeDuplicates: boolean): { toCreate: ClassifiedRow[]; summary: ImportSummary }

// reports/*
resolvePeriod(preset: 'week'|'month'|'year'|'custom', ref: string, from?: string, to?: string): Period
computeReport(data: ReportData, filters: ReportFilters, actor: Actor, now: Date): Report

// log redaction (api, mas puro)
redact(value: unknown): unknown   // mascara password, token, cookie, phone, email, address, body
```

#### Matriz de permissões (`authorize`)

A regra é avaliada nesta ordem:

1. Recurso de outra Organização → `not_found`. (2.3, 2.4)
2. Gestor → `allow` em tudo da própria Organização.
3. Acolhedor em visitante cujo Responsável não é ele → `not_found`. (9.5)
4. Acolhedor em visitante cujo Responsável é ele:
   - `visitor.read`, `visitor.move` e `visitor.annotate` → `allow`. (9.3)
   - `visitor.edit` → `allow` só se ele também criou o visitante. Caso contrário, `forbidden`. (9.4)
   - `visitor.changeResponsible` e `visitor.delete` → `forbidden`. (9.6, 9.7)
5. Acolhedor em `workflow.configure`, `tag.manage`, `user.manage`, `import.run` ou `report.filterByResponsible` → `forbidden`. (4.7, 5.13, 8.7, 12.15, 13.5)
6. `note.edit` → `allow` só para o autor da nota, na mesma Organização. Caso contrário, `forbidden`. (11.4)

As consultas de listagem (quadro e relatórios) aplicam o mesmo escopo no SQL (`responsible_id = $actor` para Acolhedor). Um teste de integração compara o resultado do SQL com o da função `authorize`.

### Autenticação

- **Senha**: `scrypt` com N=2^15, r=8, p=1, sal aleatório de 16 bytes e chave de 32 bytes, guardada como `scrypt$15$8$1$<salt b64>$<hash b64>`. A comparação usa `timingSafeEqual`. Se o e-mail não existe, a API calcula o hash de uma senha fictícia para igualar o tempo de resposta. A resposta de falha é sempre `401 {"error":"E-mail ou senha inválidos"}`. (3.2, 3.7)
- **Senha mínima**: 8 caracteres e no máximo 200. (3.8)
- **Bloqueio**: tabela `login_throttle` por `email_key`, guardando as falhas dos últimos 15 min e `blocked_until`. Na 5ª falha dentro de 15 min, o e-mail fica bloqueado por 15 min a partir dela, com resposta `429 {"error":"Muitas tentativas. Tente novamente em 15 minutos."}`. Um login com sucesso zera o contador. (3.3)
- **Sessão**: token aleatório de 32 bytes, enviado ao navegador em cookie `__Host-vs` (HttpOnly, Secure, SameSite=Strict, Path=/, Max-Age de 7 dias, renovado junto com `last_seen_at`). O banco guarda só o hash. A sessão é inválida se `now - last_seen_at > 7 dias` ou se foi revogada. Desativar o usuário revoga todas as sessões dele. (3.9, 3.10, 4.4)
- **Convite e redefinição**: token aleatório de 32 bytes. O banco guarda o hash, o tipo, `expires_at` (7 dias para convite, 1 hora para redefinição) e `used_at`. O link usa fragmento (`/convite#t=...`), que o navegador não envia ao servidor, então o token não aparece em logs do CloudFront. Um novo convite invalida os anteriores do mesmo usuário. (3.4–3.6, 4.8)
- **CSRF**: o cookie é SameSite=Strict, a origem é única, o Origin é verificado em métodos que alteram dados e a API exige `Content-Type: application/json`.

### Importação de planilha

1. **No portal**:
   - O arquivo é lido no navegador: CSV com `papaparse`, XLSX com `read-excel-file`, que lê só a primeira aba. Antes de ler, o portal rejeita arquivos acima de 5 MB. Depois da leitura, rejeita mais de 2.000 linhas de dados. (12.2, 12.5)
   - `mapHeaders` exige `nome` e `telefone` e aceita `endereço` opcional. Os nomes são normalizados com NFD sem diacríticos, minúsculas e trim. Colunas extras são ignoradas. (12.3, 12.4)
2. **Prévia**:
   - O portal envia as linhas normalizadas (até 2.000, somente nome, telefone e endereço) para `POST /api/imports/preview`.
   - A API carrega os telefones já existentes no workflow de destino e roda `classifyRows`.
   - O portal mostra a tabela com o status de cada linha e o motivo. Nada é gravado nesse passo. (12.6–12.8)
3. **Confirmação** (`POST /api/imports`):
   - A API reclassifica as linhas, sem confiar no cliente, e roda `selectForImport`.
   - Cria `imports(status='running')`.
   - Insere os visitantes com `visible=false` e `import_id`, junto com o evento de criação (`origin='importacao'`) e as linhas de `visitor_tags`. As inserções vão em lotes de no máximo `floor(2900 / (2 + nTags))` visitantes por transação, por causa do limite de 3.000 linhas do DSQL.
   - Cada importação aceita no máximo 5 tags (`IMPORT_LIMITS.maxTags`; a sexta dá 422 "Escolha no máximo 5 tags por importação"), porque com 2.000 linhas isso dá até 5 lotes, cerca de 10 s, dentro dos 29 s da Lambda, enquanto 50 tags exigiriam 37 lotes e passariam do tempo.
   - Publica tudo em uma última transação: `UPDATE visitors SET visible=true WHERE import_id=$1` (até 2.000 linhas) e `imports.status='committed'`, somando no máximo 2.001 linhas.
   - Se falhar, apaga em lotes as linhas com `import_id` e `visible=false` e marca `status='failed'`. Importações `running` com mais de 15 min são limpas no início da próxima importação da Organização. Todas as consultas de leitura filtram `visible = true`. (12.9–12.14)
4. **Resposta**: `{created, skipped: {invalid, duplicate}}`, sempre com `created + invalid + duplicate_ignorados = total`. (12.12)

### Relatórios (`computeReport`)

Os dados de entrada (`ReportData`) são carregados pela API já restritos à Organização e com `visible = true`. Eles incluem os visitantes (etapa atual, responsável, criador, tags, `first_visit_date`, `stage_entered_at`), as etapas (posição, tipo, prazo), os eventos de movimentação (com `from_position`, `to_position`, `to_kind`, `movement_status`, `from_stage_entered_at`, `actor_id`) e as notas de contato (`author_id`, `created_at`). Todas as datas são interpretadas em America/Sao_Paulo. O Período é `[from, to]`, com as duas datas incluídas.

**Escopo:**
- **V** (visitantes considerados): para o Gestor, todos os visitantes da Organização, ou só os do Responsável escolhido no filtro. Para o Acolhedor, só os visitantes em que ele é o Responsável. Sobre esse conjunto aplicam-se os filtros de Workflow (um ou todos) e de Tags (o visitante tem qualquer uma das escolhidas). (13.2, 13.3, 13.5, 13.6)
- **Contatos e movimentações**: os registros sobre visitantes que passam nos filtros de Workflow e Tags e cuja data cai no Período. Para o Acolhedor, só os que ele próprio fez (`author_id` ou `actor_id` igual ao dele), mesmo que o visitante tenha sido reatribuído depois. Para o Gestor com filtro de Responsável, só os feitos por essa pessoa.
- **C** (coorte do Período): os visitantes de V cuja `first_visit_date` cai no Período. A "data de registro" é a data da primeira visita, porque visitantes importados ou migrados têm data de criação diferente.

| Indicador | Definição | Req. |
|---|---|---|
| Participantes | Visitantes de V com alguma atividade no Período: `first_visit_date`, movimentação ou nota | 13.7 |
| Novos visitantes | \|C\| | 13.7 |
| Visitantes por etapa (agora) | Contagem de V por etapa atual do workflow escolhido. Sem workflow escolhido, o portal pede para escolher um. | 13.8 |
| Movimentações por status | Movimentações no Período agrupadas em avançou, retrocedeu, concluiu e encerrou (status gravado no momento da movimentação) | 13.9 |
| Novos por subperíodo | Semana → por dia; mês → por semana ISO (segunda a domingo, cortada nas bordas do mês); ano ou personalizado → por mês. Inclui baldes com zero. | 13.10 |
| Taxa de retorno | % de C que chegou a uma etapa de posição ≥ 1: etapa atual com posição ≥ 1 ou alguma movimentação com `to_position ≥ 1`. Fica vazia se \|C\| = 0. | 13.11 |
| Taxa de integração e de desistência | % de C com etapa atual ou alguma movimentação para etapa do tipo concluído (integração) ou encerrado (desistência). O mesmo visitante pode contar nas duas. | 13.12 |
| Eficiência dos contatos | (a) contatos no Período; (b) mediana, em dias com 1 casa, entre 00:00 de `first_visit_date` e o primeiro contato de cada visitante de C que teve contato (mínimo zero); (c) % de C com primeiro contato em até 7 dias | 13.13 |
| Tempo médio por etapa | Média de `(created_at - from_stage_entered_at)` em dias das movimentações do Período, agrupadas pela etapa de origem | 13.14 |
| Atrasados agora | Visitantes de V com `isOverdue(etapa, stage_entered_at, now)` | 13.15 |
| Tabela por Responsável (só Gestor) | Uma linha por usuário e uma linha "Sem responsável", com visitantes atribuídos de V, contatos e movimentações no Período por autor e atrasados | 13.16 |

A função é pura e determinística. Ela ordena internamente pelos ids, então a ordem de entrada não muda o resultado (13.18). Se V estiver vazio e não houver contatos nem movimentações no Período, devolve `empty: true` e o portal mostra a mensagem de estado vazio (13.17). O portal desenha os gráficos com `recharts` (barras, linhas e cartões numéricos), com filtros de Workflow, Tags (seleção múltipla), Período (semana, mês, ano, personalizado com seletor de datas) e Responsável (só para o Gestor). Os filtros ficam na URL (query string) para que a página possa ser compartilhada e recarregada.

### Portal_Visitantes

- **Rotas**:
  - Públicas: `/login`, `/convite`, `/esqueci-senha`, `/redefinir-senha`.
  - Autenticadas: `/` (quadro), `/relatorios`.
  - Só para o Gestor: `/importar`, `/usuarios`, `/tags`. A configuração do workflow abre em diálogo no quadro.
- **`AuthContext`**: carrega `GET /api/me` e redireciona para `/login` quando recebe 401. Os menus e botões dependem do perfil (9.10), mas a regra de verdade continua na API.
- **Quadro**:
  - Reaproveita o comportamento da v1: colunas, arrastar e soltar nativo, botões ← →, seletor de etapa, movimentação otimista que volta em caso de erro, selo "Atrasado" e busca.
  - Novidades: tags e Responsável no card, telefone com `whatsappLink` (`target="_blank" rel="noopener noreferrer"`) e filtros por tag e Responsável (o de Responsável só para o Gestor). (7, 8.6, 10)
- **Diálogo do visitante**:
  - Campos: nome, telefone (com link do WhatsApp), e-mail, endereço, primeira visita, origem, Responsável (seleção só para o Gestor), tags e observações.
  - Histórico com `mergeHistory`, notas com o rótulo "editada · data", edição só nas notas do próprio usuário e opção "contato realizado" com canal. (11)
- **Layout**: responsivo, com a barra superior virando menu inferior abaixo de 1024 px. O quadro rola na horizontal, com colunas de 280 px. (1.6)

### Ferramentas do Operador_Plataforma

`visitantes/api/src/cli/create-org.ts --name "<igreja>" --gestor-email <email> --gestor-name "<nome>"` roda localmente com credenciais AWS do Operador e usa o papel `admin` do DSQL. Ele cria a Organização e o primeiro Gestor (`invited`) e envia o convite pelo SES. Fica fora da API pública de propósito: nenhum usuário do portal cria organizações. (2.1)

### Ferramenta_Migração

1. `export-v1.sh` roda via SSM na EC2 dentro de `BEGIN READ ONLY` e exporta um JSON com organizações, líderes (id, nome, e-mail, papel), workflows, etapas, cards e eventos da v1. O arquivo é enviado ao S3 em `migracao/visitantes-v1-<data>.json` com SSE e removido da EC2. O Pastoreio não é alterado. (14.8)
2. `map-v1.ts` (puro) transforma o export no modelo novo:
   - Cada organização vira uma Organização com `legacy_id`.
   - Cada coordenador vira Gestor. Cada líder ou secretário que criou ou aparece em cards ou eventos vira Acolhedor. Todos entram com status `invited` e sem senha. (14.3)
   - Workflows e etapas são copiados com `legacy_id`, incluindo os arquivados.
   - O Responsável de cada card é o criador migrado, se ele era líder ou secretário. Caso contrário, fica vazio. (14.4)
   - Eventos `note` viram notas sem marcação de contato. Eventos `moved` recebem posições e tipo calculados pelas etapas atuais, `movement_status` pela regra `movementStatus`, e `from_stage_entered_at` pelo evento anterior do mesmo card. Eventos `created` e `edited` são copiados.
   - Todas as datas são preservadas. (14.2, 14.5)
3. `run.ts --dry-run` mostra as contagens por entidade e não grava nada. Sem `--dry-run`, grava em lotes de até 2.500 linhas e cerca de 8 MiB de texto (o limite do DSQL é 10 MB por transação; ver Data Models) com `INSERT ... ON CONFLICT (legacy_id) DO NOTHING`, então rodar de novo não duplica nada. No final, compara as contagens de origem e destino. (14.1, 14.6, 14.7)
4. Os convites dos usuários migrados são enviados depois, pelo Gestor ou pelo Operador_Plataforma, com "reenviar convite".

### Saída do módulo do Pastoreio (fase final, depois de validar a migração)

- Remover as entradas "Visitantes" de `dashboard-nav.tsx` e `coordinator-nav.tsx`, as páginas `/visitantes` e `/org/visitantes`, `components/visitantes/*`, `lib/visitor-workflow*.ts` e as rotas `app/api/visitor-workflows/**` e `app/api/visitor-cards/**`, que passam a responder 404. (15.1, 15.3)
- Adicionar redirects permanentes em `next.config` de `/visitantes` e `/org/visitantes` para `https://visitantes.skillia.click/`. (15.2)
- Não criar migration de remoção: as tabelas `visitor_workflow*` e os dados continuam até uma confirmação separada. (15.4)
- Não tocar em `lib/visitor-funnel.ts` nem em `integration_stage`. (15.5)

## Data Models

DDL do DSQL: cada comando DDL roda em uma transação própria e os índices são criados com `CREATE INDEX ASYNC`. Não há `ON DELETE CASCADE`: as exclusões são explícitas, em lotes, pela aplicação. Todas as tabelas de domínio têm `organization_id` (2.2). Os ids são `uuid DEFAULT gen_random_uuid()`.

As migrations ficam em `api/src/db/migrations/NNN_descricao.sql`, com um comando por arquivo. Tabelas e índices usam `IF NOT EXISTS`, para que uma execução interrompida entre o DDL e o registro em `schema_migrations` possa ser repetida. Depois de cada `CREATE INDEX ASYNC`, o runner (`api/src/db/migrate.ts`) espera o job com `CALL sys.wait_for_job(job_id)` (no DSQL é procedimento, não função) e confere `pg_index.indisvalid`.

```sql
CREATE TABLE organizations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name varchar(120) NOT NULL,
  legacy_id uuid UNIQUE, created_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id),
  name varchar(120) NOT NULL, email varchar(254) NOT NULL, email_key varchar(254) NOT NULL UNIQUE, phone varchar(13),
  role varchar(10) NOT NULL CHECK (role IN ('gestor','acolhedor')),
  status varchar(12) NOT NULL CHECK (status IN ('invited','active','deactivated')),
  password_hash varchar(200), legacy_id uuid UNIQUE, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE auth_tokens (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id),
  kind varchar(6) NOT NULL CHECK (kind IN ('invite','reset')), token_hash char(64) NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL, used_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id),
  token_hash char(64) NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz);

CREATE TABLE login_throttle (email_key varchar(254) PRIMARY KEY, failures jsonb NOT NULL DEFAULT '[]', blocked_until timestamptz);

CREATE TABLE workflows (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id),
  name varchar(100) NOT NULL, name_key varchar(100) NOT NULL,
  unique_slot varchar(40) NOT NULL DEFAULT 'active',     -- 'active' ou o id quando arquivado
  archived_at timestamptz, created_by uuid, legacy_id uuid UNIQUE, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, name_key, unique_slot));     -- nome único só entre os ativos (5.3)

CREATE TABLE stages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, workflow_id uuid NOT NULL REFERENCES workflows(id),
  name varchar(60) NOT NULL, name_key varchar(60) NOT NULL, position int NOT NULL, color varchar(10) NOT NULL DEFAULT 'slate',
  expected_days int CHECK (expected_days BETWEEN 1 AND 365), kind varchar(8) NOT NULL CHECK (kind IN ('open','done','dropped')),
  legacy_id uuid UNIQUE, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (workflow_id, name_key));

CREATE TABLE tags (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id),
  name varchar(40) NOT NULL, name_key varchar(40) NOT NULL, color varchar(10) NOT NULL, UNIQUE (organization_id, name_key));

CREATE TABLE visitors (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, workflow_id uuid NOT NULL REFERENCES workflows(id),
  stage_id uuid NOT NULL REFERENCES stages(id), responsible_id uuid, created_by uuid,
  full_name varchar(255) NOT NULL, phone varchar(13), email varchar(254), address varchar(300),
  first_visit_date date NOT NULL, origin varchar(255), notes varchar(2000),
  stage_entered_at timestamptz NOT NULL DEFAULT now(), visible boolean NOT NULL DEFAULT true, import_id uuid,
  legacy_id uuid UNIQUE, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX ASYNC idx_visitors_org_workflow ON visitors (organization_id, workflow_id, stage_id);
CREATE INDEX ASYNC idx_visitors_org_responsible ON visitors (organization_id, responsible_id);
CREATE INDEX ASYNC idx_visitors_workflow_phone ON visitors (workflow_id, phone);
CREATE INDEX ASYNC idx_visitors_import ON visitors (import_id);

CREATE TABLE visitor_tags (visitor_id uuid NOT NULL, tag_id uuid NOT NULL, organization_id uuid NOT NULL, PRIMARY KEY (visitor_id, tag_id));
CREATE INDEX ASYNC idx_visitor_tags_tag ON visitor_tags (tag_id);

CREATE TABLE notes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, visitor_id uuid NOT NULL,
  author_id uuid, author_name varchar(120) NOT NULL, body varchar(2000) NOT NULL,
  is_contact boolean NOT NULL DEFAULT false, channel varchar(10) CHECK (channel IN ('whatsapp','ligacao','presencial','outro')),
  created_at timestamptz NOT NULL DEFAULT now(), edited_at timestamptz, legacy_id uuid UNIQUE);
CREATE INDEX ASYNC idx_notes_visitor ON notes (visitor_id, created_at);
CREATE INDEX ASYNC idx_notes_org_contact ON notes (organization_id, is_contact, created_at);

CREATE TABLE visitor_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, visitor_id uuid NOT NULL,
  type varchar(20) NOT NULL CHECK (type IN ('created','moved','edited','responsible_changed','note_edited')),
  origin varchar(10) NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual','importacao','migracao')),
  from_stage_id uuid, to_stage_id uuid, from_stage_name varchar(60), to_stage_name varchar(60),
  from_position int, to_position int, to_kind varchar(8), movement_status varchar(10)
    CHECK (movement_status IN ('avancou','retrocedeu','concluiu','encerrou')),
  from_stage_entered_at timestamptz, from_responsible_name varchar(120), to_responsible_name varchar(120),
  actor_id uuid, actor_name varchar(120), created_at timestamptz NOT NULL DEFAULT now(), legacy_id uuid UNIQUE);
CREATE INDEX ASYNC idx_events_visitor ON visitor_events (visitor_id, created_at);
CREATE INDEX ASYNC idx_events_org_type_date ON visitor_events (organization_id, type, created_at);

CREATE TABLE imports (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, workflow_id uuid NOT NULL,
  stage_id uuid NOT NULL, created_by uuid NOT NULL, status varchar(10) NOT NULL CHECK (status IN ('running','committed','failed')),
  total_rows int NOT NULL, created_count int NOT NULL DEFAULT 0, skipped jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz);

CREATE TABLE schema_migrations (filename varchar(200) PRIMARY KEY, checksum char(64) NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());

-- Papel da Lambda: um comando por migration
CREATE ROLE app_user WITH LOGIN;
AWS IAM GRANT app_user TO 'arn:aws:iam::<conta>:role/visitantes-api-role';
GRANT SELECT ON organizations TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON users, auth_tokens, sessions, login_throttle, workflows, stages, tags,
  visitors, visitor_tags, notes, visitor_events, imports TO app_user;   -- schema_migrations fica só com o admin
```

Não há `GRANT USAGE ON SCHEMA public`: o DSQL recusa GRANT no schema `public` (SQLSTATE `0A000`, "feature not supported on system entity"), e o `public` já dá `USAGE` a todos os papéis.

Observações:

- **Snapshots de nome**: `author_name`, `actor_name`, `from_responsible_name` e `to_responsible_name` guardam o nome no momento do registro. Assim, remover um usuário (4.5) não apaga o nome do autor no histórico. Ao remover, `responsible_id` dos visitantes dele vira NULL, `author_id` e `actor_id` ficam como estão (o usuário não existe mais, mas o nome está salvo) e as sessões e tokens são apagados.
- **Exclusão de visitante** (9.8, 16.6): na mesma transação, ou em lotes se houver mais de 2.900 linhas, apaga `visitor_tags`, `notes`, `visitor_events` e o visitante.
- **Exclusão de tag** (8.4): apaga `visitor_tags` em lotes e depois a tag.
- **Validação de tipos**: os campos `jsonb` (`failures` e `skipped`) são validados pelo código antes de gravar.
- **Validado no cluster real em 22/12/2026** (`api/src/db/validate-dsql.ts`, que pode ser repetido):
  - As `UNIQUE` compostas e a `PRIMARY KEY` composta de `visitor_tags` recusam duplicatas com `23505`.
  - As chaves estrangeiras recusam referência inexistente e exclusão de linha referenciada com `23503`.
  - Os `CHECK` recusam valores fora da lista com `23514`.
  - Colunas `jsonb` com `||`, `@>`, `->>` e `jsonb_array_length` funcionam, e JSON inválido dá `22P02`.
  - `ON CONFLICT (legacy_id) DO NOTHING` funciona.
- **Conflito otimista**: duas transações que alteram a mesma linha, ou que excluem uma etapa enquanto outra insere um visitante nela, fazem a segunda falhar no `COMMIT` com SQLSTATE `40001`. `OC000` ou `OC001` aparecem só na mensagem ("change conflicts with another transaction (OC000)"), então o `withTx` deve testar o SQLSTATE `40001`.
- **Limites por transação**: 2.900 linhas entram numa transação (cerca de 2 s), e o formato da importação (966 visitantes, 966 eventos e 966 tags) também entra. 3.001 linhas são recusadas com `54000` ("transaction row limit exceeded"). O limite de 10 MB também pesa: 2.900 visitantes com todos os textos no tamanho máximo (8,5 MiB de texto) são recusados com `54000` ("transaction size limit 10mb exceeded"). A importação não chega lá, porque só grava nome, telefone e endereço. Lotes que gravam visitantes completos ou notas (Ferramenta_Migração) precisam limitar também os bytes, a no máximo cerca de 8 MiB de texto por transação.
- **Privilégios do `app_user`**: conferidos só pelo catálogo (`has_table_privilege`), porque o DSQL não aceita `SET ROLE` (`0A000`) e só a role da Lambda entra como `app_user`. A conexão de verdade é testada no smoke test do primeiro deploy.

## Error Handling

| Situação | HTTP | Mensagem (pt-BR) |
|---|---|---|
| Sem cookie, sessão inválida, expirada ou usuário desativado | 401 | "Sua sessão expirou. Entre novamente." |
| Login inválido | 401 | "E-mail ou senha inválidos" (igual para os dois casos) |
| Bloqueio por tentativas | 429 | "Muitas tentativas. Tente novamente em 15 minutos." |
| Convite ou link de redefinição inválido, usado ou expirado | 410 | "Este link não é mais válido. Peça um novo convite." / "...Peça uma nova redefinição." |
| Origem inválida (`originGuard`) | 403 | "Acesso negado" |
| `authorize` → `forbidden` | 403 | "Você não tem permissão para executar esta ação." |
| `authorize` → `not_found` ou id inexistente/malformado | 404 | "Não encontrado" (mesma resposta para outra organização) |
| Validação (zod) | 422 | Mensagem do primeiro campo inválido, por exemplo "Telefone deve ter de 10 a 13 dígitos" |
| Nome duplicado (violação de unicidade `23505`) | 409 | "Já existe um workflow, etapa ou tag com este nome" |
| Etapa com visitantes sem destino | 409 | "Esta etapa tem N visitante(s). Escolha para qual etapa movê-los." |
| Ação que deixaria a organização sem Gestor ativo | 409 | "A organização precisa de pelo menos um gestor ativo." |
| Workflow arquivado ou sem etapas | 422 | "Este workflow está arquivado" / "Este workflow ainda não tem etapas" |
| Planilha sem colunas, grande demais ou com linhas demais | 422 (e no portal, antes do envio) | "Colunas obrigatórias ausentes: nome, telefone" / "Limite: 5 MB e 2.000 linhas" |
| Conflito otimista do DSQL depois de 3 tentativas | 503 | "O sistema está ocupado. Tente de novo." |
| Falha ao enviar e-mail pelo SES | 502 na criação do usuário (o usuário é criado; o Gestor pode reenviar) | "Usuário criado, mas o convite não foi enviado. Use 'Reenviar convite'." |
| Erro inesperado | 500 | "Erro interno. Tente novamente." e log com `requestId`, já passado por `redact()` |

Regras de log: JSON estruturado com `requestId`, rota, status, duração, `userId` e `orgId`. O conteúdo das requisições não entra no log. Campos sensíveis são mascarados por `redact()`. (16.3)

O portal mostra as mensagens da API em um banner ou embaixo do campo. Movimentação otimista volta ao estado anterior em qualquer erro (10.6). Um 401 redireciona para `/login?voltar=<rota>`.

## Testing Strategy

**Ferramentas** (versões exatas no `visitantes/package.json`): `vitest` para testes unitários, de integração e de UI (jsdom + Testing Library), `fast-check` para os testes de propriedade, PGlite para integração SQL local e Puppeteer para o smoke test de ponta a ponta no ambiente publicado.

1. **Testes de propriedade** (`shared`, `api/auth`, `api/log`, `migration/map`): uma propriedade por item da seção Correctness Properties, cada uma com no mínimo 100 execuções (`fc.assert(..., { numRuns: 100 })` ou mais) e com o comentário `// Feature: visitantes-app, Property N: ...`.
2. **Testes de exemplo e de casos limite**:
   - Modelo inicial do workflow (5.2).
   - Senha com 7, 8 e 200 caracteres (3.8).
   - E-mail duplicado com maiúsculas diferentes (4.2).
   - Prazo de 0, 1, 365, 366 e 1,5 dias (5.7).
   - E-mails inválidos (6.4).
   - Nota com 0, 2.000 e 2.001 caracteres e só espaços (11.1).
   - Planilha com 2.000 e 2.001 linhas e com 5 MB (12.5).
   - Planilha XLSX com várias abas (12.2).
   - Workflow sem etapas (6.9).
   - Movimentação para a mesma etapa (10.7).
   - Estado vazio dos relatórios (13.17).
3. **Integração** (repositórios e rotas contra PGlite, com o mesmo DDL sem `ASYNC`):
   - Isolamento entre organizações.
   - Escopo SQL igual ao de `authorize`.
   - Desativar e remover usuário (4.4, 4.5).
   - Excluir etapa com destino (5.9, 5.10), arquivar workflow (5.12) e excluir tag (8.4).
   - Eventos de criação e de troca de Responsável (6.10, 9.9) e exclusão em cascata pela aplicação (9.8, 16.6).
   - Edição de nota (11.3).
   - Importação com falha injetada no meio (12.13, 12.14).
   - Migração rodada duas vezes (14.1, 14.7).
4. **Compatibilidade com o DSQL** (uma vez, no início): criar o cluster e aplicar o DDL real com `ASYNC`. Validar as `UNIQUE` compostas, as chaves estrangeiras, o `jsonb`, a repetição em conflito (duas transações concorrentes) e um lote de 2.900 linhas. Diferenças encontradas voltam para o DDL antes do resto da implementação.
5. **UI** (jsdom):
   - Quadro: arrastar, botões, volta em caso de erro, selo Atrasado e filtros.
   - Diálogo: link do WhatsApp com `target=_blank` e nota editada só pelo autor.
   - Telas visíveis por perfil (9.10, 10.10, 11.7, 12.1, 13.1, 13.4).
   - Prévia da importação e estado vazio dos relatórios.
6. **Smoke e infraestrutura** (depois do deploy):
   - HTTPS no subdomínio (1.1) e build só com arquivos estáticos (1.2).
   - Login e quadro funcionando com a EC2 do Pastoreio desligada (1.3, 1.4).
   - Página a 360 px no Puppeteer (1.6).
   - `curl` direto no endpoint do API Gateway, sem o cabeçalho secreto, recebendo 403 (1.5).
   - Criptografia, PITR ou backup ativos e restauração de teste em um cluster temporário (16.4, 16.5).
   - Varredura de segredos no CI (`gitleaks`) (16.7).
7. **Pastoreio** (fase de saída): `tsc`, `npm run build`, redirects, rotas antigas respondendo 404 e o funil automático intacto (15.1–15.5).

## Correctness Properties

Nas propriedades abaixo, "para qualquer" significa entradas geradas pelo `fast-check`. Cada propriedade vira um único teste.

### Property 1: Guarda de origem
*Para qualquer* conjunto de cabeçalhos e método HTTP, `originGuard` aceita a requisição se e somente se `X-Origin-Verify` for igual ao segredo e, nos métodos que alteram dados, `Origin` for exatamente a origem do portal.
**Validates: Requirements 1.5**

### Property 2: Isolamento entre organizações
*Para qualquer* ator, ação e recurso de uma Organização diferente da do ator, `authorize` devolve `not_found`, nunca `allow` nem `forbidden`.
**Validates: Requirements 2.3, 2.4, 9.5**

### Property 3: Matriz de permissões por perfil
*Para qualquer* ator da mesma Organização do recurso, qualquer ação e qualquer combinação de Responsável, criador e autor, o resultado de `authorize` é igual ao de uma tabela de referência escrita à parte: Gestor recebe `allow` em tudo, exceto editar nota de outro autor ou de autor removido, que dá `forbidden` (11.4); Acolhedor recebe `not_found` em visitante de outro Responsável, `allow` em ler, mover e anotar os próprios, `allow` em editar só se também for o criador, e `forbidden` em trocar Responsável, excluir, configurar workflow, gerenciar tags e usuários, importar, filtrar relatório por Responsável e editar nota de outro autor.
**Validates: Requirements 4.7, 5.13, 8.7, 9.1, 9.2, 9.3, 9.4, 9.6, 9.7, 11.4, 12.15**

### Property 4: Responsável forçado para o Acolhedor
*Para qualquer* Acolhedor e qualquer Responsável pedido (vazio, outro usuário ou o próprio), `resolveResponsible` devolve o id do Acolhedor. *Para qualquer* Gestor, devolve exatamente o Responsável pedido.
**Validates: Requirements 6.7**

### Property 5: Mensagem genérica de login
*Para qualquer* e-mail e senha, a resposta de falha de login para "e-mail inexistente" e para "senha errada" tem o mesmo status e o mesmo corpo.
**Validates: Requirements 3.2**

### Property 6: Bloqueio por tentativas
*Para qualquer* sequência ordenada de tentativas (horário e sucesso ou falha), `isBlocked` depois de `registerAttempt` sucessivos é igual ao de um modelo de referência: bloqueado no instante t se e somente se existir uma 5ª falha consecutiva (sem sucesso entre elas) com as 5 falhas dentro de 15 minutos e t estiver a menos de 15 minutos dessa 5ª falha.
**Validates: Requirements 3.3**

### Property 7: Validade de convites, redefinições e sessões
*Para qualquer* token com criação, uso e instante atual, `tokenIsValid` é verdadeiro se e somente se o token não foi usado e a idade é no máximo 7 dias (convite) ou 1 hora (redefinição). *Para qualquer* sessão, `sessionIsValid` é verdadeiro se e somente se não foi revogada e `now - lastSeenAt` é no máximo 7 dias.
**Validates: Requirements 3.5, 3.6, 3.9**

### Property 8: Hash de senha
*Para quaisquer* senhas p e q, com q diferente de p, `verify(hash(p), p)` é verdadeiro, `verify(hash(p), q)` é falso e duas chamadas de `hash(p)` geram textos diferentes, sem conter p.
**Validates: Requirements 3.7**

### Property 9: Sempre há um Gestor ativo
*Para qualquer* organização com pelo menos um Gestor ativo e qualquer sequência de alterações de usuários (criar, mudar perfil, desativar, reativar, remover), aplicando só as aceitas por `canChangeUser`, a organização continua com pelo menos um Gestor ativo depois de cada passo.
**Validates: Requirements 4.6**

### Property 10: Chave de nome sem diferença de maiúsculas e espaços
*Para qualquer* nome e qualquer variação dele só em maiúsculas e minúsculas ou espaços nas bordas e repetidos, `nameKey` dá o mesmo resultado. *Para quaisquer* dois nomes com `nameKey` diferente, o validador de unicidade aceita os dois na mesma Organização ou Workflow.
**Validates: Requirements 5.3, 5.6, 8.2**

### Property 11: Reordenação só com permutação exata
*Para qualquer* lista de ids de etapas e qualquer proposta de ordem, `validateOrder` aceita se e somente se a proposta contém cada id exatamente uma vez. Quando aceita, as posições resultantes são 0..n-1 na ordem proposta.
**Validates: Requirements 5.8**

### Property 12: Data padrão em São Paulo
*Para qualquer* instante, `todayInSaoPaulo` é igual à data no calendário de America/Sao_Paulo daquele instante, calculada com `Intl.DateTimeFormat` como referência.
**Validates: Requirements 6.3**

### Property 13: Telefone normalizado e validado
*Para qualquer* texto, `normalizePhone` devolve só dígitos, é idempotente (`normalizePhone(normalizePhone(x)) = normalizePhone(x)`) e `isValidPhone` é verdadeiro se e somente se o resultado tem de 10 a 13 dígitos.
**Validates: Requirements 6.5, 6.6**

### Property 14: Link do WhatsApp
*Para qualquer* telefone válido com d dígitos, `whatsappLink` é `https://wa.me/55<dígitos>` quando d está entre 10 e 11 e `https://wa.me/<dígitos>` quando d está entre 12 e 13. Retirar o prefixo devolve o número com DDI correto.
**Validates: Requirements 7.2, 7.3**

### Property 15: Status da movimentação
*Para quaisquer* etapas de origem e destino diferentes, `movementStatus` devolve "concluiu" se o destino é do tipo concluído, "encerrou" se é do tipo encerrado e, nos outros casos, "avançou" se a posição de destino é maior que a de origem e "retrocedeu" se é menor.
**Validates: Requirements 10.5**

### Property 16: Atrasado
*Para qualquer* etapa, data de entrada e instante atual, `isOverdue` é verdadeiro se e somente se a etapa é do tipo em andamento, tem prazo definido e o número de dias completos desde a entrada é maior que o prazo.
**Validates: Requirements 10.8, 13.15**

### Property 17: Filtros do quadro
*Para qualquer* conjunto de cards e qualquer combinação de filtros (nome, tag, Responsável, Atrasado), o resultado de `filterBoard` é um subconjunto da entrada em que todo card atende a todos os filtros ativos, todo card que atende a todos fica no resultado e, sem filtros, o resultado é igual à entrada.
**Validates: Requirements 10.9**

### Property 18: Ordem do histórico
*Para quaisquer* notas e eventos, `mergeHistory` devolve uma permutação da união deles, em ordem decrescente de data e com desempate estável por id.
**Validates: Requirements 11.6**

### Property 19: Mapeamento de colunas da planilha
*Para qualquer* cabeçalho formado por variações (maiúsculas, acentos, espaços) de "nome", "telefone" e "endereço" misturadas com colunas aleatórias, `mapHeaders` encontra o índice de cada coluna conhecida presente, ignora as demais e devolve como ausentes exatamente as obrigatórias que não aparecem.
**Validates: Requirements 12.3, 12.4**

### Property 20: Classificação das linhas
*Para quaisquer* linhas e telefones já existentes, `classifyRows` dá a cada linha exatamente uma classe. A linha é inválida se e somente se o nome está vazio ou o telefone não é válido. Uma linha válida é duplicada se e somente se o telefone normalizado está entre os existentes ou em uma linha válida anterior do arquivo.
**Validates: Requirements 12.7, 12.8**

### Property 21: Seleção e resumo da importação
*Para quaisquer* linhas classificadas e qualquer valor de `includeDuplicates`, `selectForImport` nunca inclui linhas inválidas, inclui todas as válidas, inclui as duplicadas se e somente se `includeDuplicates` for verdadeiro, e no resumo `criadas + inválidas + duplicadas ignoradas` é igual ao total de linhas. Reclassificar no servidor as mesmas linhas com os mesmos telefones existentes dá a mesma classificação do portal.
**Validates: Requirements 12.9, 12.10, 12.11, 12.12**

### Property 22: Escopo do relatório por perfil
*Para quaisquer* dados de uma Organização, o relatório do Gestor é igual ao relatório de referência calculado sobre todos os dados. *Para qualquer* Acolhedor, acrescentar ou alterar visitantes de outros Responsáveis e contatos ou movimentações feitos por outros usuários não muda nenhum número do relatório dele.
**Validates: Requirements 13.2, 13.3**

### Property 23: Coerência e monotonicidade dos filtros
*Para quaisquer* dados e filtros, `computeReport(dados, filtros)` é igual a `computeReport(dados restritos aos que atendem Workflow e Tags, filtros sem Workflow e Tags)`. Acrescentar uma restrição (reduzir o Período, escolher um Workflow ou Responsável) nunca aumenta participantes, novos visitantes, contatos ou movimentações.
**Validates: Requirements 13.6**

### Property 24: Invariantes de soma do relatório
*Para quaisquer* dados e filtros válidos: a soma de visitantes por etapa é igual ao total de V no Workflow escolhido; a soma das movimentações por status é igual ao total de movimentações do Período; os baldes por subperíodo cobrem o Período sem lacuna nem sobreposição, com a granularidade do preset, e somam o número de novos visitantes; a soma da coluna "visitantes atribuídos" da tabela por Responsável, incluindo "Sem responsável", é igual a \|V\|.
**Validates: Requirements 13.8, 13.9, 13.10, 13.16**

### Property 25: Indicadores iguais ao modelo de referência
*Para quaisquer* dados e filtros, participantes, novos visitantes, taxa de retorno, taxa de integração, taxa de desistência, contatos, mediana até o primeiro contato, % de primeiro contato em até 7 dias, tempo médio por etapa e atrasados são iguais aos de uma implementação de referência ingênua, escrita de forma independente a partir das definições da seção Relatórios. Toda taxa fica entre 0 e 100 ou vazia quando a coorte é vazia, e toda duração é ≥ 0.
**Validates: Requirements 13.7, 13.11, 13.12, 13.13, 13.14, 13.15**

### Property 26: Determinismo do relatório
*Para quaisquer* dados, filtros e instante, calcular o relatório duas vezes, ou com as listas de entrada embaralhadas, dá resultados idênticos.
**Validates: Requirements 13.18**

### Property 27: Mapeamento da migração
*Para qualquer* export v1 gerado (organizações, líderes, workflows, etapas, cards, eventos), `mapV1`:
- preserva a contagem por entidade, com eventos `note` virando notas e os demais virando eventos;
- mantém todas as referências apontando para registros mapeados;
- preserva todas as datas;
- cria Gestor para cada coordenador e Acolhedor para cada líder ou secretário envolvido, todos `invited`;
- define o Responsável como o criador migrado quando ele era líder ou secretário e vazio nos outros casos;
- produz exatamente a mesma saída quando chamado de novo com a mesma entrada.
**Validates: Requirements 14.2, 14.3, 14.4, 14.5**

### Property 28: Autenticação obrigatória
*Para qualquer* rota registrada que não esteja na lista de rotas públicas e qualquer método, uma requisição sem sessão válida recebe 401 e não executa o handler.
**Validates: Requirements 16.1**

### Property 29: Entrada inválida nunca gera erro 500
*Para qualquer* corpo JSON gerado aleatoriamente (tipos errados, campos faltando, textos longos demais) enviado às rotas de criação e edição, a resposta é 4xx com mensagem em português e nada é gravado.
**Validates: Requirements 16.2**

### Property 30: Dados sensíveis fora dos logs
*Para qualquer* objeto aninhado que contenha as chaves sensíveis (password, token, cookie, phone, email, address, body) com valores aleatórios, a saída serializada de `redact()` não contém nenhum desses valores, e as chaves não sensíveis ficam como estavam.
**Validates: Requirements 16.3**
