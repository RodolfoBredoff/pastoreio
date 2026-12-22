# Implementation Plan: Sistema_Visitantes

## Overview

Implementação em TypeScript, na pasta `visitantes/` (workspaces `shared`, `api`, `web`, `migration`) com infraestrutura em Terraform (`visitantes/infra`). A ordem é esta: isolar o Pastoreio da pasta nova, validar o DSQL cedo, escrever as regras puras com testes de propriedade, depois a API, o portal, o deploy, a migração e, por último, a saída do módulo do Pastoreio. Passos que alteram AWS, produção ou o `main` exigem aprovação explícita do usuário antes de rodar.

## Tasks

- [x] 1. Estrutura do projeto e isolamento do Pastoreio
  - [x] 1.1 Criar o workspace `visitantes/`
    - `visitantes/package.json` com workspaces `shared`, `api`, `web` e `migration`, e lockfile próprio
    - Dependências com versões exatas: typescript, vitest, fast-check, zod, pg, @aws-sdk/dsql-signer, @aws-sdk/client-sesv2, @aws-sdk/client-ssm, esbuild, vite, react, react-dom, react-router, tailwindcss, recharts, papaparse, read-excel-file, @electric-sql/pglite, jsdom e @testing-library/*
    - `tsconfig.base.json` estrito, `vitest.config.ts` por workspace e scripts `test`, `typecheck` e `build`
    - Conferir que o `package-lock.json` da raiz do Pastoreio não mudou
    - _Requirements: 1.2, 1.3_
  - [x] 1.2 Fazer o Pastoreio ignorar `visitantes/`
    - Adicionar `visitantes` ao `exclude` do `tsconfig.json`, ao `.dockerignore` e aos `ignorePatterns` do `.eslintrc.json`
    - Adicionar `paths-ignore: ['visitantes/**', '.kiro/**']` em `.github/workflows/deploy-aws.yml`
    - Rodar `npx tsc --noEmit -p .` e `npm run build` do Pastoreio para confirmar que nada mudou
    - _Requirements: 1.3, 15.5_

- [x] 2. Infraestrutura base e validação do Aurora DSQL
  - [x] 2.1 Terraform do banco e dos segredos (`visitantes/infra`)
    - Cluster Aurora DSQL de região única com proteção contra exclusão
    - Plano do AWS Backup diário com retenção de 35 dias
    - Parâmetros SecureString `/visitantes/origin-verify-secret` e `/visitantes/session-pepper` no SSM
    - Role IAM da Lambda com `dsql:DbConnect`, `ses:SendEmail`, `ssm:GetParameter` em `/visitantes/*` e logs
    - Rodar `terraform plan` e só aplicar com aprovação do usuário
    - _Requirements: 1.3, 16.4, 16.5, 16.7_
  - [x] 2.2 Validar a compatibilidade do DDL com o DSQL
    - Escrever `api/src/db/migrations/001_*.sql` com um DDL por arquivo e índices `CREATE INDEX ASYNC`, como no design
    - Escrever o runner `api/src/db/migrate.ts`, com um comando por transação e controle em `schema_migrations`
    - Aplicar no cluster real e validar: `UNIQUE` compostas, chaves estrangeiras, `jsonb`, conflito otimista entre duas transações e um lote de 2.900 linhas
    - Corrigir o DDL e o design se algo não funcionar
    - _Requirements: 2.2, 5.3, 5.6, 8.2, 12.14_
  - [x] 2.3 Terraform da borda e da API
    - Certificado ACM de `visitantes.skillia.click` validado por DNS
    - Bucket S3 privado com OAC
    - CloudFront com Function de fallback da SPA, response headers policy (HSTS, CSP, X-Frame-Options) e comportamento `/api/*` sem cache, enviando `X-Origin-Verify`
    - API Gateway HTTP API com limite de estágio, Lambda `nodejs24.x` arm64, logs com retenção de 30 dias e alias no Route53
    - _Requirements: 1.1, 1.2, 1.3, 1.5, 16.4_
  - [x] 2.4 E-mail e role de deploy
    - Conferir ou configurar a identidade `skillia.click` no SES e o acesso de produção
    - Criar a role OIDC do GitHub restrita a: S3 do portal, invalidação do CloudFront e atualização do código da Lambda
    - _Requirements: 3.6, 4.1_

- [x] 3. Pacote `shared`: validações e regras do quadro
  - [x] 3.1 Implementar `phone.ts`, `whatsapp.ts`, `names.ts`, `dates.ts` e os esquemas `zod` de entrada
    - `normalizePhone`, `isValidPhone`, `whatsappLink`, `nameKey`, `cleanName` e `todayInSaoPaulo`
    - Esquemas de visitante, etapa, workflow, tag, nota e usuário, com mensagens em português e limites de tamanho
    - _Requirements: 5.7, 6.3, 6.4, 6.5, 6.6, 7.2, 7.3, 11.1, 16.2_
  - [ ]* 3.2 Teste de propriedade: telefone normalizado e validado
    - **Property 13: Telefone normalizado e validado**
    - **Validates: Requirements 6.5, 6.6**
  - [ ]* 3.3 Teste de propriedade: link do WhatsApp
    - **Property 14: Link do WhatsApp**
    - **Validates: Requirements 7.2, 7.3**
  - [ ]* 3.4 Teste de propriedade: chave de nome
    - **Property 10: Chave de nome sem diferença de maiúsculas e espaços**
    - **Validates: Requirements 5.3, 5.6, 8.2**
  - [ ]* 3.5 Teste de propriedade: data padrão em São Paulo
    - **Property 12: Data padrão em São Paulo**
    - **Validates: Requirements 6.3**
  - [ ]* 3.6 Testes de casos limite dos esquemas
    - Prazo de 0, 1, 365, 366 e 1,5 dias; e-mails inválidos; nota com 0, 2.000 e 2.001 caracteres e só espaços
    - _Requirements: 5.7, 6.4, 11.1_
  - [x] 3.7 Implementar `movement.ts`, `overdue.ts`, `validateOrder`, `board-filter.ts` e `history.ts`
    - `movementStatus`, `isOverdue`, `validateOrder`, `filterBoard` e `mergeHistory`, conforme as assinaturas do design
    - _Requirements: 5.8, 10.5, 10.8, 10.9, 11.6_
  - [ ]* 3.8 Teste de propriedade: status da movimentação
    - **Property 15: Status da movimentação**
    - **Validates: Requirements 10.5**
  - [ ]* 3.9 Teste de propriedade: atrasado
    - **Property 16: Atrasado**
    - **Validates: Requirements 10.8, 13.15**
  - [ ]* 3.10 Teste de propriedade: reordenação de etapas
    - **Property 11: Reordenação só com permutação exata**
    - **Validates: Requirements 5.8**
  - [ ]* 3.11 Teste de propriedade: filtros do quadro
    - **Property 17: Filtros do quadro**
    - **Validates: Requirements 10.9**
  - [ ]* 3.12 Teste de propriedade: ordem do histórico
    - **Property 18: Ordem do histórico**
    - **Validates: Requirements 11.6**

- [x] 4. Pacote `shared`: permissões
  - [x] 4.1 Implementar `policy.ts` e `users.ts`
    - `authorize` na ordem da matriz do design, `resolveResponsible` e `canChangeUser`
    - _Requirements: 2.3, 2.4, 4.6, 4.7, 5.13, 6.7, 8.7, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 11.4, 12.15, 13.5_
  - [x] 4.2 Teste de propriedade: isolamento entre organizações
    - **Property 2: Isolamento entre organizações**
    - **Validates: Requirements 2.3, 2.4, 9.5**
  - [x] 4.3 Teste de propriedade: matriz de permissões
    - Tabela de referência escrita à parte da implementação
    - **Property 3: Matriz de permissões por perfil**
    - **Validates: Requirements 4.7, 5.13, 8.7, 9.1, 9.2, 9.3, 9.4, 9.6, 9.7, 11.4, 12.15**
  - [x] 4.4 Teste de propriedade: Responsável do Acolhedor
    - **Property 4: Responsável forçado para o Acolhedor**
    - **Validates: Requirements 6.7**
  - [ ]* 4.5 Teste de propriedade: sempre há um Gestor ativo
    - **Property 9: Sempre há um Gestor ativo**
    - **Validates: Requirements 4.6**

- [x] 5. Pacote `shared`: regras puras de autenticação
  - [x] 5.1 Implementar `auth/throttle.ts` e `auth/tokens.ts`
    - `registerAttempt`, `isBlocked`, `tokenIsValid` (convite com 7 dias, redefinição com 1 h, uso único) e `sessionIsValid` (7 dias sem atividade, revogação)
    - _Requirements: 3.3, 3.5, 3.6, 3.9_
  - [x] 5.2 Teste de propriedade: bloqueio por tentativas
    - Modelo de referência separado
    - **Property 6: Bloqueio por tentativas**
    - **Validates: Requirements 3.3**
  - [x] 5.3 Teste de propriedade: validade de tokens e sessões
    - **Property 7: Validade de convites, redefinições e sessões**
    - **Validates: Requirements 3.5, 3.6, 3.9**

- [x] 6. Checkpoint: regras puras
  - Rodar `typecheck` e `vitest run` do `shared` sem falhas. Perguntar ao usuário se surgirem dúvidas.

- [x] 7. Base da API_Visitantes
  - [x] 7.1 Implementar o acesso ao banco
    - `db/client.ts`: `pg`, token IAM do `@aws-sdk/dsql-signer` renovado antes de expirar e conexão reaproveitada entre invocações
    - `db/retry.ts`: `withTx` com até 3 tentativas para o SQLSTATE `40001` (`OC000` e `OC001` só aparecem na mensagem), com espera aleatória
    - Script de migrations no CI
    - _Requirements: 1.3, 2.2_
  - [x] 7.2 Implementar o pipeline HTTP
    - `handler.ts`, `router.ts` (lista de rotas públicas), `http.ts`, `errors.ts` (tabela de erros do design) e `log.ts` com `redact()` e `requestId`
    - `auth/origin-guard.ts`
    - Checagem de `Content-Type: application/json` nos métodos que alteram dados
    - Rota `GET /api/health`
    - _Requirements: 1.5, 16.1, 16.2, 16.3_
  - [x] 7.3 Teste de propriedade: guarda de origem
    - **Property 1: Guarda de origem**
    - **Validates: Requirements 1.5**
  - [x] 7.4 Teste de propriedade: autenticação obrigatória
    - **Property 28: Autenticação obrigatória**
    - **Validates: Requirements 16.1**
  - [ ]* 7.5 Teste de propriedade: dados sensíveis fora dos logs
    - **Property 30: Dados sensíveis fora dos logs**
    - **Validates: Requirements 16.3**
  - [x] 7.6 Montar o ambiente de testes de integração com PGlite
    - Aplicar o mesmo DDL, trocando `CREATE INDEX ASYNC` por `CREATE INDEX`
    - Fábricas de organizações, usuários, workflows e visitantes
    - Helper para chamar o `handler` com cookie e cabeçalhos
    - _Requirements: 2.2_

- [x] 8. API: autenticação e contas
  - [x] 8.1 Implementar `auth/password.ts`
    - `scrypt` com N=2^15, r=8, p=1, formato versionado, `timingSafeEqual` e hash fictício para e-mail inexistente
    - Senha de 8 a 200 caracteres
    - _Requirements: 3.2, 3.7, 3.8_
  - [x] 8.2 Teste de propriedade: hash de senha
    - **Property 8: Hash de senha**
    - **Validates: Requirements 3.7**
  - [x] 8.3 Implementar login, logout e sessão
    - Rotas `POST /api/auth/login` e `/logout` e `GET /api/me`
    - Repositório de `sessions` (hash do token com pepper, cookie `__Host-vs`, `last_seen_at` a cada 10 min) e de `login_throttle` usando as funções do `shared`
    - Usuário desativado recebe 401
    - _Requirements: 3.1, 3.2, 3.3, 3.9, 3.10_
  - [x] 8.4 Implementar convite e redefinição de senha
    - `mail/ses.ts` e templates em português
    - Repositório de `auth_tokens` (hash, `expires_at`, `used_at`, invalidação dos anteriores)
    - Rotas `accept-invite`, `forgot` (sempre 202) e `reset`, com link no fragmento `#t=`
    - _Requirements: 3.4, 3.5, 3.6, 3.8, 4.8_
  - [x] 8.5 Teste de propriedade: mensagem genérica de login
    - **Property 5: Mensagem genérica de login**
    - **Validates: Requirements 3.2**
  - [ ]* 8.6 Testes de exemplo de autenticação
    - Login válido; senha com 7, 8 e 200 caracteres; convite usado ou expirado responde 410
    - Redefinição com uso único; sessão de usuário desativado responde 401
    - _Requirements: 3.1, 3.4, 3.5, 3.6, 3.8, 3.10_
  - [x] 8.7 Implementar o CLI `api/src/cli/create-org.ts`
    - Cria a Organização e o primeiro Gestor `invited`, com o papel `admin` do DSQL, e envia o convite
    - _Requirements: 2.1_

- [x] 9. API: gestão de usuários
  - [x] 9.1 Implementar as rotas `/api/users`
    - Listar, criar (com convite), editar, desativar ou reativar e remover, mais `POST /:id/invite` e `GET /assignable`
    - Unicidade por `email_key`, `canChangeUser` para nunca ficar sem Gestor ativo e revogação de sessões ao desativar
    - Ao remover: limpar `responsible_id` dos visitantes e manter `author_name` e `actor_name`
    - Se o SES falhar, criar o usuário e responder 502 com a mensagem do design
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 6.8_
  - [ ]* 9.2 Testes de integração de usuários
    - E-mail duplicado com maiúsculas diferentes; desativar encerra sessões e mantém os dados
    - Remover limpa o Responsável e preserva o nome do autor; último Gestor protegido; Acolhedor recebe 403
    - _Requirements: 4.2, 4.4, 4.5, 4.6, 4.7_

- [x] 10. API: workflows, etapas e tags
  - [x] 10.1 Implementar as rotas de workflows e etapas
    - Criar (com modelo inicial), renomear (`name_key` e `unique_slot`), excluir ou arquivar
    - Etapas: criar no fim, editar, reordenar com `validateOrder`, excluir com `move_to` (eventos `moved` com status e `from_stage_entered_at`, posições recompactadas)
    - Exclusões em lotes de até 2.900 linhas por transação
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10, 5.11, 5.12, 5.13_
  - [x] 10.2 Implementar as rotas de tags
    - Catálogo da organização: criar, renomear, mudar cor e excluir, removendo antes de `visitor_tags` em lotes
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.7_
  - [ ]* 10.3 Testes de integração de workflows, etapas e tags
    - Modelo inicial; nome duplicado só entre ativos; excluir etapa sem e com destino; arquivar; excluir tag; Acolhedor recebe 403
    - _Requirements: 5.2, 5.3, 5.9, 5.10, 5.11, 5.12, 8.4_

- [x] 11. API: visitantes, movimentação e anotações
  - [x] 11.1 Implementar o cadastro e o quadro de visitantes
    - `POST /api/workflows/:id/visitors`: primeira etapa ou a escolhida, data padrão em São Paulo, telefone só com dígitos, `resolveResponsible` e evento `created`
    - `GET /board` com escopo SQL por perfil e `visible = true`
    - `GET/PATCH/DELETE /api/visitors/:id` com `authorize`; evento `edited` e `responsible_changed`; exclusão explícita de tags, notas e eventos
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10, 8.5, 9.1, 9.2, 9.4, 9.5, 9.6, 9.7, 9.8, 9.9, 10.1, 10.2, 16.6_
  - [x] 11.2 Implementar `POST /api/visitors/:id/move`
    - Atualiza a etapa e `stage_entered_at`
    - Evento com nomes, posições, `to_kind`, `movement_status`, `from_stage_entered_at` e ator
    - Mover para a mesma etapa não faz nada
    - _Requirements: 9.3, 10.5, 10.7_
  - [x] 11.3 Implementar as anotações
    - `POST /api/visitors/:id/notes` com `is_contact` e canal
    - `PATCH /api/notes/:id` só para o autor, com `edited_at` e evento `note_edited`
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.6_
  - [ ]* 11.4 Testes de integração de visitantes
    - O escopo SQL do quadro é igual ao filtro por `authorize` em dados gerados
    - Eventos de criação, movimentação e troca de Responsável
    - Exclusão remove notas, eventos e tags; edição de nota guarda a data original e marca a edição; outra organização responde 404
    - _Requirements: 2.3, 2.4, 6.10, 9.2, 9.8, 9.9, 10.5, 11.3, 16.6_
  - [ ]* 11.5 Teste de propriedade: entrada inválida nunca gera erro 500
    - **Property 29: Entrada inválida nunca gera erro 500**
    - **Validates: Requirements 16.2**

- [x] 12. Checkpoint: núcleo da API
  - Rodar `typecheck` e `vitest run` de `shared` e `api` sem falhas. Perguntar ao usuário se surgirem dúvidas.

- [x] 13. Importação de planilha
  - [x] 13.1 Implementar `shared/import/*`
    - `mapHeaders` (NFD sem acentos, minúsculas, trim), `classifyRows` e `selectForImport` com resumo
    - _Requirements: 12.3, 12.4, 12.7, 12.8, 12.9, 12.10, 12.11, 12.12_
  - [ ]* 13.2 Teste de propriedade: mapeamento de colunas
    - **Property 19: Mapeamento de colunas da planilha**
    - **Validates: Requirements 12.3, 12.4**
  - [ ]* 13.3 Teste de propriedade: classificação das linhas
    - **Property 20: Classificação das linhas**
    - **Validates: Requirements 12.7, 12.8**
  - [ ]* 13.4 Teste de propriedade: seleção e resumo
    - **Property 21: Seleção e resumo da importação**
    - **Validates: Requirements 12.9, 12.10, 12.11, 12.12**
  - [x] 13.5 Implementar as rotas de importação
    - `POST /api/imports/preview` com os telefones existentes no workflow
    - `POST /api/imports`: reclassifica, cria `imports(running)` e insere `visible=false` em lotes de `floor(2900/(2+nTags))` com evento `created` de origem `importacao` e tags
    - Publica em uma transação final; em falha, limpa e marca `failed`; limpa importações paradas há mais de 15 min
    - Limites de 2.000 linhas; somente Gestor
    - _Requirements: 12.5, 12.6, 12.9, 12.10, 12.11, 12.12, 12.13, 12.14, 12.15_
  - [ ]* 13.6 Testes de integração da importação
    - Falha injetada no meio não deixa visitantes visíveis nem sobras; eventos de origem `importacao`
    - 2.000 linhas aceitas e 2.001 recusadas; Acolhedor recebe 403
    - _Requirements: 12.5, 12.13, 12.14, 12.15_

- [x] 14. Relatórios
  - [x] 14.1 Implementar `shared/reports/periods.ts` e `compute.ts`
    - `resolvePeriod` (semana ISO, mês, ano, personalizado) e `computeReport` com as definições da tabela do design
    - Escopo por perfil, filtros, `empty: true` e ordenação interna por id
    - _Requirements: 13.2, 13.3, 13.6, 13.7, 13.8, 13.9, 13.10, 13.11, 13.12, 13.13, 13.14, 13.15, 13.16, 13.17, 13.18_
  - [x] 14.2 Escrever o modelo de referência dos relatórios para os testes
    - Implementação ingênua e independente, só para testes, e gerador `fast-check` de `ReportData` coerente
    - _Requirements: 13.7, 13.11, 13.12, 13.13, 13.14, 13.15_
  - [ ]* 14.3 Teste de propriedade: escopo por perfil
    - **Property 22: Escopo do relatório por perfil**
    - **Validates: Requirements 13.2, 13.3**
  - [ ]* 14.4 Teste de propriedade: coerência e monotonicidade dos filtros
    - **Property 23: Coerência e monotonicidade dos filtros**
    - **Validates: Requirements 13.6**
  - [ ]* 14.5 Teste de propriedade: invariantes de soma
    - **Property 24: Invariantes de soma do relatório**
    - **Validates: Requirements 13.8, 13.9, 13.10, 13.16**
  - [ ]* 14.6 Teste de propriedade: modelo de referência
    - **Property 25: Indicadores iguais ao modelo de referência**
    - **Validates: Requirements 13.7, 13.11, 13.12, 13.13, 13.14, 13.15**
  - [ ]* 14.7 Teste de propriedade: determinismo
    - **Property 26: Determinismo do relatório**
    - **Validates: Requirements 13.18**
  - [x] 14.8 Implementar `GET /api/reports`
    - Valida os filtros e recusa `responsible_id` vindo de Acolhedor
    - Carrega visitantes, etapas, movimentações e contatos da organização com `visible = true` e chama `computeReport`
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6_

- [x] 15. Portal: base e autenticação
  - [x] 15.1 Criar o app Vite
    - React, Tailwind e componentes de UI (button, input, dialog, select, badge, confirm-dialog)
    - `api-client.ts` (JSON, mensagens de erro, 401 redireciona para `/login?voltar=`), `AuthContext` com `GET /api/me`, rotas por perfil
    - Layout responsivo (menu inferior abaixo de 1024 px)
    - _Requirements: 1.2, 1.6, 9.10_
  - [x] 15.2 Criar as páginas `/login`, `/convite`, `/esqueci-senha` e `/redefinir-senha`
    - O token é lido do fragmento da URL
    - _Requirements: 3.1, 3.2, 3.4, 3.6, 3.8_

- [x] 16. Portal: quadro e visitante
  - [x] 16.1 Implementar o quadro
    - Comportamento da v1: colunas, arrastar e soltar, botões ← →, movimentação otimista com reversão, selo Atrasado e busca
    - Card com tags, Responsável e telefone com link do WhatsApp (`target=_blank`, `rel=noopener noreferrer`)
    - Filtros por tag e Responsável (só Gestor)
    - _Requirements: 7.1, 7.4, 8.6, 10.1, 10.2, 10.3, 10.4, 10.6, 10.8, 10.9, 10.10_
  - [x] 16.2 Implementar o diálogo do visitante
    - Campos novos (e-mail, endereço, Responsável só para o Gestor, tags) e seletor de etapa
    - Histórico com `mergeHistory`, rótulo "editada · data", edição só das próprias notas e opção "contato realizado" com canal
    - Excluir só para o Gestor
    - _Requirements: 6.1, 6.2, 6.8, 7.1, 8.5, 9.10, 10.4, 11.1, 11.2, 11.3, 11.5, 11.6, 11.7_
  - [x] 16.3 Implementar o diálogo de configuração do workflow (só Gestor)
    - Criar com modelo inicial, renomear, etapas (nome, cor, prazo, tipo, ordem), excluir com escolha de destino e arquivar
    - _Requirements: 5.1, 5.2, 5.4, 5.5, 5.8, 5.9, 5.10, 5.11, 5.12_
  - [ ]* 16.4 Testes de UI do quadro e dos diálogos
    - Arrastar e botões; reversão em erro; Atrasado; filtros; link do WhatsApp
    - Telas por perfil (Acolhedor sem configuração, sem filtro de Responsável e sem excluir); edição só da própria nota
    - _Requirements: 7.1, 7.4, 9.10, 10.3, 10.4, 10.6, 10.8, 10.10, 11.5, 11.7_

- [x] 17. Portal: páginas do Gestor
  - [x] 17.1 Implementar `/usuarios` e `/tags`
    - Usuários: lista, criar com convite, editar, desativar ou reativar, remover com confirmação, reenviar convite
    - Tags: catálogo com cor
    - _Requirements: 4.1, 4.3, 4.4, 4.5, 4.8, 8.1, 8.3, 8.4_
  - [x] 17.2 Implementar `/importar`
    - Leitura no navegador (`papaparse` e `read-excel-file`, primeira aba); limites de 5 MB e 2.000 linhas antes do envio
    - Prévia com status e motivo; escolha de workflow, etapa, Responsável, tags e "incluir duplicados"; resumo final
    - _Requirements: 12.1, 12.2, 12.4, 12.5, 12.6, 12.10, 12.12_
  - [ ]* 17.3 Testes de UI das páginas do Gestor
    - XLSX com várias abas; prévia; resumo; páginas escondidas para o Acolhedor
    - _Requirements: 12.1, 12.2, 12.6, 12.12, 9.10_

- [x] 18. Portal: relatórios
  - [x] 18.1 Implementar `/relatorios` com `recharts`
    - Cartões de participantes, novos, taxas e eficiência
    - Barras por etapa e por status, linha de novos por subperíodo, tempo médio por etapa, atrasados e tabela por Responsável (só Gestor)
    - Filtros de Workflow, Tags, Período e Responsável (só Gestor), guardados na URL; estado vazio
    - _Requirements: 13.1, 13.4, 13.5, 13.7, 13.8, 13.9, 13.10, 13.11, 13.12, 13.13, 13.14, 13.15, 13.16, 13.17_
  - [ ]* 18.2 Testes de UI dos relatórios
    - Mudar um filtro refaz a consulta com os parâmetros certos; estado vazio; filtro de Responsável escondido para o Acolhedor
    - _Requirements: 13.4, 13.5, 13.6, 13.17_

- [x] 19. Checkpoint: sistema completo em ambiente local
  - Rodar `typecheck`, `vitest run` e o build dos quatro workspaces sem falhas. Perguntar ao usuário se surgirem dúvidas.

- [ ] 20. CI/CD e primeiro deploy
  - [x] 20.1 Criar `.github/workflows/visitantes.yml`
    - Disparo por `paths: visitantes/**`
    - Passos: `npm ci`, typecheck, testes, build, `gitleaks`
    - Só no `main`: migrations, atualização da Lambda, envio ao S3 com cache por tipo de arquivo, invalidação e smoke test (`/api/health` responde 200, `/api/me` responde 401)
    - _Requirements: 1.1, 1.2, 16.7_
  - [x] 20.2 Fazer o primeiro deploy (só com aprovação do usuário)
    - `terraform apply` da borda e da API, push e criação da organização e do primeiro Gestor com `create-org`
    - _Requirements: 1.1, 1.3, 2.1_
  - [-] 20.3 Rodar os smoke tests no ambiente publicado
    - HTTPS no subdomínio; login e quadro com a EC2 do Pastoreio desligada
    - Chamada direta ao API Gateway sem o cabeçalho secreto responde 403; página a 360 px no Puppeteer
    - Restauração de teste do backup em um cluster temporário
    - _Requirements: 1.1, 1.4, 1.5, 1.6, 16.4, 16.5_

- [ ] 21. Migração dos dados da v1
  - [x] 21.1 Criar `migration/src/export-v1.sh`
    - Roda via SSM na EC2 dentro de `BEGIN READ ONLY`
    - Exporta o JSON da v1 e envia ao S3 com SSE; remove o arquivo local
    - _Requirements: 14.8_
  - [x] 21.2 Implementar `migration/src/map-v1.ts` (puro)
    - Organizações, Gestores e Acolhedores `invited`, workflows, etapas, Responsável pelo criador
    - Notas a partir de eventos `note`; movimentações com posições, status e `from_stage_entered_at`; datas preservadas; `legacy_id` em tudo
    - _Requirements: 14.2, 14.3, 14.4, 14.5_
  - [ ]* 21.3 Teste de propriedade: mapeamento da migração
    - **Property 27: Mapeamento da migração**
    - **Validates: Requirements 14.2, 14.3, 14.4, 14.5**
  - [x] 21.4 Implementar `migration/src/run.ts`
    - `--dry-run` sem escrita; gravação em lotes de até 2.500 linhas com `ON CONFLICT (legacy_id) DO NOTHING`; relatório de contagens origem e destino
    - Teste de integração com PGlite: rodar duas vezes e conferir que nada duplicou
    - _Requirements: 14.1, 14.6, 14.7_
  - [~] 21.5 Executar a migração em produção (só com aprovação do usuário)
    - Dry-run, conferência, execução e conferência das contagens
    - Envio dos convites aos usuários migrados; remoção do export do S3 depois de validar
    - _Requirements: 14.1, 14.2, 14.6_

- [ ] 22. Saída do módulo do Pastoreio
  - [~] 22.1 Remover o módulo Visitantes do Pastoreio
    - Entradas de menu, páginas `/visitantes` e `/org/visitantes`, `components/visitantes`, `lib/visitor-workflow*.ts` e rotas `app/api/visitor-workflows/**` e `app/api/visitor-cards/**`
    - Redirects permanentes para `https://visitantes.skillia.click/`
    - Sem migration de remoção de tabelas
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5_
  - [~] 22.2 Validar e publicar o Pastoreio (push só com aprovação do usuário)
    - `npx tsc --noEmit -p .`, `npm run build`, conferência dos redirects e das rotas antigas respondendo 404
    - Funil automático (`lib/visitor-funnel.ts`) intacto
    - _Requirements: 15.1, 15.2, 15.3, 15.5_

- [~] 23. Checkpoint final
  - Rodar todos os testes e smoke tests sem falhas, conferir a migração e o Pastoreio sem o módulo. Perguntar ao usuário se surgirem dúvidas.

## Notes

- Tarefas marcadas com `*` são opcionais e podem ser puladas para um MVP mais rápido. Os testes de propriedade de segurança e autenticação (Properties 1 a 8 e 28) são obrigatórios.
- Cada teste de propriedade roda com pelo menos 100 iterações e leva o comentário `// Feature: visitantes-app, Property N: ...`.
- `terraform apply`, migrations em produção, push para o `main`, execução da migração de dados e push do Pastoreio exigem aprovação explícita do usuário antes de rodar.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "2.1", "3.1", "3.7", "4.1", "5.1"] },
    { "id": 2, "tasks": ["2.2", "2.3", "2.4", "3.2", "3.3", "3.4", "3.5", "3.6", "3.8", "3.9", "3.10", "3.11", "3.12", "4.2", "4.3", "4.4", "4.5", "5.2", "5.3", "13.1", "14.1"] },
    { "id": 3, "tasks": ["6", "7.1", "13.2", "13.3", "13.4", "14.2"] },
    { "id": 4, "tasks": ["7.2", "7.6", "14.3", "14.4", "14.5", "14.6", "14.7"] },
    { "id": 5, "tasks": ["7.3", "7.4", "7.5", "8.1", "15.1"] },
    { "id": 6, "tasks": ["8.2", "8.3"] },
    { "id": 7, "tasks": ["8.4", "8.5", "15.2"] },
    { "id": 8, "tasks": ["8.6", "8.7", "9.1", "10.1", "10.2"] },
    { "id": 9, "tasks": ["9.2", "10.3", "11.1"] },
    { "id": 10, "tasks": ["11.2", "11.3"] },
    { "id": 11, "tasks": ["11.4", "11.5", "12"] },
    { "id": 12, "tasks": ["13.5", "14.8", "16.1", "16.3", "17.1"] },
    { "id": 13, "tasks": ["13.6", "16.2", "17.2", "18.1"] },
    { "id": 14, "tasks": ["16.4", "17.3", "18.2"] },
    { "id": 15, "tasks": ["19"] },
    { "id": 16, "tasks": ["20.1", "21.1", "21.2"] },
    { "id": 17, "tasks": ["20.2", "21.3", "21.4"] },
    { "id": 18, "tasks": ["20.3"] },
    { "id": 19, "tasks": ["21.5"] },
    { "id": 20, "tasks": ["22.1"] },
    { "id": 21, "tasks": ["22.2"] },
    { "id": 22, "tasks": ["23"] }
  ]
}
```
