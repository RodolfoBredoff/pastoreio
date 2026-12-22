# Requirements Document

## Introduction

Este documento define a separação do módulo Visitantes (hoje dentro do Pastoreio, v1 em produção desde 06/12/2026) em um sistema independente, publicado em um subdomínio próprio. O novo sistema mantém o workflow estilo kanban customizável da v1 e acrescenta: contas e perfis próprios, importação de planilha, novos campos no visitante (e-mail, responsável, endereço, tags, link de WhatsApp), edição de anotações pelo autor e uma página de relatórios com gráficos filtráveis.

Decisões já tomadas com o usuário:

- O sistema tem contas próprias (e-mail e senha), sem depender do login do Pastoreio.
- Os dados da v1 são migrados para o novo sistema e, depois da validação, o módulo sai do Pastoreio.
- O sistema atende várias organizações, com dados separados entre elas.
- Os perfis se chamam Gestor de acolhimento e Acolhedor.
- A parte estática pode ficar em AWS, GitHub Pages ou Cloudflare Pages. A gravação de dados roda em serverless na AWS. A escolha exata fica para o design.

Fora do escopo desta versão: uso offline, envio automático de mensagens (WhatsApp, e-mail ou SMS), automações de movimentação entre etapas e integração contínua com o Pastoreio além da migração única.

## Glossary

- **Sistema_Visitantes**: o novo sistema completo, formado pelo Portal_Visitantes e pela API_Visitantes.
- **Portal_Visitantes**: a aplicação web estática servida no subdomínio de visitantes e usada no navegador (computador e celular).
- **API_Visitantes**: o backend serverless na AWS que autentica usuários, aplica permissões e grava e lê os dados.
- **Pastoreio**: o sistema atual de pequenos grupos, que hoje contém o módulo Visitantes v1.
- **Operador_Plataforma**: a pessoa que administra a infraestrutura (hoje, o Rodolfo). Cria organizações e o primeiro Gestor de cada uma.
- **Organização**: igreja ou instituição atendida. Todos os dados pertencem a exatamente uma Organização.
- **Usuário**: pessoa com conta no Sistema_Visitantes, vinculada a uma Organização e a um Perfil.
- **Perfil**: nível de permissão do Usuário. Pode ser Gestor ou Acolhedor.
- **Gestor**: Perfil "Gestor de acolhimento". Configura workflows, gerencia Usuários, importa planilhas e vê todos os Visitantes e relatórios da Organização.
- **Acolhedor**: Perfil "Acolhedor". Faz os contatos com os Visitantes atribuídos a ele e vê relatórios apenas do próprio trabalho.
- **Workflow**: quadro kanban com nome definido pelo Gestor, composto por Etapas ordenadas.
- **Etapa**: coluna de um Workflow, com nome, cor, posição, prazo esperado em dias (opcional) e tipo.
- **Tipo_de_Etapa**: classificação da Etapa. Pode ser "em andamento", "concluído" (visitante integrado) ou "encerrado" (visitante desistiu).
- **Visitante**: card de um Workflow que representa uma pessoa acompanhada. Fica em exatamente uma Etapa por vez.
- **Responsável**: o Acolhedor ou Gestor atribuído a um Visitante para fazer os contatos. Pode ficar vazio.
- **Tag**: rótulo do catálogo da Organização que pode ser aplicado a Visitantes.
- **Anotação**: texto registrado no histórico de um Visitante por um Usuário.
- **Registro_de_Contato**: Anotação marcada como contato realizado, com canal (WhatsApp, ligação, presencial ou outro).
- **Evento_de_Histórico**: registro automático de criação, movimentação entre Etapas, edição de dados ou edição de Anotação de um Visitante.
- **Movimentação**: mudança de um Visitante de uma Etapa para outra.
- **Status_de_Movimentação**: classificação de uma Movimentação. Pode ser "avançou" (para Etapa de posição maior), "retrocedeu" (para posição menor), "concluiu" (para Etapa do tipo concluído) ou "encerrou" (para Etapa do tipo encerrado).
- **Atrasado**: Visitante em Etapa do tipo "em andamento" com prazo esperado definido, parado nela há mais dias que esse prazo.
- **Importador_Planilha**: componente que lê planilhas CSV ou XLSX e cria Visitantes em lote.
- **Módulo_Relatórios**: subpágina do Portal_Visitantes com indicadores e gráficos consolidados.
- **Período**: intervalo de datas usado em filtros. Pode ser semana, mês, ano ou intervalo personalizado.
- **Ferramenta_Migração**: processo único que copia os dados da v1 do Pastoreio para o Sistema_Visitantes.
- **Link_WhatsApp**: link `https://wa.me/<número>` gerado a partir do telefone do Visitante.

## Requirements

### Requirement 1: Sistema independente em subdomínio próprio

**User Story:** Como Operador_Plataforma, quero o sistema de visitantes separado do Pastoreio, em um subdomínio próprio, para que ele funcione e evolua sem depender da EC2 do Pastoreio.

#### Acceptance Criteria

1. THE Portal_Visitantes SHALL be served over HTTPS from a dedicated visitor subdomain distinct from the Pastoreio domain.
2. THE Portal_Visitantes SHALL consist only of static files that require no application server to be delivered.
3. THE API_Visitantes SHALL run on AWS serverless services and SHALL NOT depend on the Pastoreio EC2 instance being running.
4. WHILE the Pastoreio EC2 instance is stopped, THE Sistema_Visitantes SHALL continue to accept logins, reads and writes.
5. THE API_Visitantes SHALL accept browser requests only from the Portal_Visitantes origin.
6. THE Portal_Visitantes SHALL be usable on mobile screens of 360 px width and on desktop screens.

### Requirement 2: Organizações e isolamento de dados

**User Story:** Como Operador_Plataforma, quero atender várias organizações com dados separados, para que uma igreja nunca veja os dados de outra.

#### Acceptance Criteria

1. WHEN the Operador_Plataforma creates an Organização with a name and the e-mail of its first Gestor, THE Sistema_Visitantes SHALL create the Organização and an invitation for that Gestor.
2. THE API_Visitantes SHALL associate every Workflow, Etapa, Visitante, Tag, Anotação and Usuário with exactly one Organização.
3. WHEN a Usuário requests any record, THE API_Visitantes SHALL return the record only if it belongs to the Usuário's Organização.
4. IF a Usuário requests a record of another Organização, THEN THE API_Visitantes SHALL respond as if the record did not exist.

### Requirement 3: Contas e autenticação

**User Story:** Como Usuário, quero entrar com e-mail e senha próprios do sistema de visitantes, para acessar apenas o que o meu Perfil permite.

#### Acceptance Criteria

1. WHEN a Usuário submits a valid e-mail and password, THE API_Visitantes SHALL start an authenticated session for that Usuário.
2. IF a login attempt has an unknown e-mail or a wrong password, THEN THE API_Visitantes SHALL reject it with the same generic message for both cases.
3. IF an e-mail accumulates 5 failed login attempts within 15 minutes, THEN THE API_Visitantes SHALL block new attempts for that e-mail for 15 minutes.
4. WHEN a Usuário opens an invitation link that is valid and unexpired, THE Portal_Visitantes SHALL require the Usuário to define a password before the first access.
5. IF an invitation link is older than 7 days or was already used, THEN THE API_Visitantes SHALL reject it and ask for a new invitation.
6. WHEN a Usuário requests password recovery for a registered e-mail, THE Sistema_Visitantes SHALL send a single-use reset link valid for 1 hour.
7. THE API_Visitantes SHALL store passwords only as salted one-way hashes.
8. THE API_Visitantes SHALL reject passwords shorter than 8 characters.
9. IF a session has had no activity for 7 days, THEN THE API_Visitantes SHALL end the session and require a new login.
10. IF a deactivated Usuário tries to log in or uses an existing session, THEN THE API_Visitantes SHALL deny access.

### Requirement 4: Perfis e gestão de usuários

**User Story:** Como Gestor, quero criar, editar, desativar e remover os perfis das pessoas que fazem os contatos, para controlar quem acessa os visitantes da Organização.

#### Acceptance Criteria

1. WHEN a Gestor creates a Usuário with name, e-mail and Perfil, THE Sistema_Visitantes SHALL create the Usuário in the Gestor's Organização and send an invitation to the e-mail.
2. IF a Gestor creates a Usuário with an e-mail already registered in the Sistema_Visitantes, THEN THE API_Visitantes SHALL reject the creation with a message saying the e-mail is already in use.
3. WHEN a Gestor edits the name, phone or Perfil of a Usuário, THE API_Visitantes SHALL save the change.
4. WHEN a Gestor deactivates a Usuário, THE API_Visitantes SHALL end that Usuário's sessions and keep that Usuário's Visitantes, Anotações and Eventos_de_Histórico.
5. WHEN a Gestor removes a Usuário, THE API_Visitantes SHALL clear the Responsável field of the Visitantes assigned to that Usuário and keep the Anotações with the author's name preserved.
6. IF an action would leave an Organização without any active Gestor, THEN THE API_Visitantes SHALL reject the action.
7. IF an Acolhedor tries to create, edit, deactivate or remove a Usuário, THEN THE API_Visitantes SHALL reject the action as forbidden.
8. WHEN a Gestor resends an invitation to a Usuário who has not defined a password, THE Sistema_Visitantes SHALL invalidate the previous invitation and send a new one.

### Requirement 5: Configuração de workflows e etapas

**User Story:** Como Gestor, quero criar workflows com nome próprio e definir as etapas de integração, para adaptar o acompanhamento ao processo da minha igreja.

#### Acceptance Criteria

1. WHEN a Gestor creates a Workflow with a non-empty name, THE API_Visitantes SHALL create the Workflow in the Gestor's Organização.
2. WHERE the Gestor chooses the starter template when creating a Workflow, THE API_Visitantes SHALL create the stages "Primeira visita", "Contato feito", "Voltou ao grupo", "Integrado" (concluído) and "Desistiu" (encerrado).
3. IF a Gestor creates or renames a Workflow with a name already used by an active Workflow of the same Organização, ignoring case, THEN THE API_Visitantes SHALL reject it.
4. WHEN a Gestor adds an Etapa, THE API_Visitantes SHALL place it after the last Etapa of the Workflow.
5. WHEN a Gestor edits the name, color, expected days or Tipo_de_Etapa of an Etapa, THE API_Visitantes SHALL save the change.
6. IF an Etapa name repeats another Etapa name of the same Workflow, ignoring case, THEN THE API_Visitantes SHALL reject it.
7. IF the expected days of an Etapa is not an integer between 1 and 365, THEN THE API_Visitantes SHALL reject it.
8. WHEN a Gestor submits a new order containing every Etapa of the Workflow exactly once, THE API_Visitantes SHALL save that order.
9. IF a Gestor deletes an Etapa that contains Visitantes without choosing a destination Etapa, THEN THE API_Visitantes SHALL reject the deletion and report how many Visitantes it contains.
10. WHEN a Gestor deletes an Etapa choosing a destination Etapa of the same Workflow, THE API_Visitantes SHALL move its Visitantes to the destination, record one Evento_de_Histórico per moved Visitante and then delete the Etapa.
11. WHEN a Gestor removes a Workflow that has no Visitantes, THE API_Visitantes SHALL delete it.
12. WHEN a Gestor removes a Workflow that has Visitantes, THE API_Visitantes SHALL archive it, keep its data and stop accepting new Visitantes in it.
13. IF an Acolhedor tries to create, edit, reorder, archive or delete a Workflow or an Etapa, THEN THE API_Visitantes SHALL reject the action as forbidden.

### Requirement 6: Cadastro do visitante

**User Story:** Como Usuário, quero registrar o visitante com nome, telefone, e-mail, endereço, responsável e tags, para ter as informações necessárias para os contatos.

#### Acceptance Criteria

1. WHEN a Usuário registers a Visitante with a non-empty name in an active Workflow, THE API_Visitantes SHALL create the Visitante in the first Etapa of the Workflow, unless the Usuário chose another Etapa.
2. THE Sistema_Visitantes SHALL store for each Visitante: name, phone, e-mail, address, first visit date, Responsável, Tags, origin or inviter, notes, creator, creation date and date of entry in the current Etapa.
3. IF the first visit date is not provided, THEN THE API_Visitantes SHALL use the current date in the America/Sao_Paulo time zone.
4. IF a provided e-mail is not in a valid e-mail format, THEN THE API_Visitantes SHALL reject the registration with a message identifying the e-mail field.
5. IF a provided phone has fewer than 10 or more than 13 digits after removing non-digit characters, THEN THE API_Visitantes SHALL reject the registration with a message identifying the phone field.
6. THE API_Visitantes SHALL store phones as digits only.
7. WHEN an Acolhedor registers a Visitante, THE API_Visitantes SHALL set that Acolhedor as the Responsável.
8. WHEN a Gestor registers or edits a Visitante, THE API_Visitantes SHALL accept as Responsável any active Usuário of the same Organização or no Responsável.
9. IF the Workflow has no Etapas, THEN THE API_Visitantes SHALL reject the registration with a message saying the Workflow has no stages.
10. WHEN a Visitante is created, THE API_Visitantes SHALL record a creation Evento_de_Histórico with the initial Etapa and the creator.

### Requirement 7: Link de WhatsApp no telefone

**User Story:** Como Acolhedor, quero um link de WhatsApp ao lado do telefone, para iniciar a conversa com um toque.

#### Acceptance Criteria

1. WHERE a Visitante has a stored phone, THE Portal_Visitantes SHALL show a Link_WhatsApp next to the phone in the Visitante card and in the Visitante details.
2. WHEN the Portal_Visitantes builds a Link_WhatsApp for a phone with 10 or 11 digits, THE Portal_Visitantes SHALL prefix the country code 55.
3. WHEN the Portal_Visitantes builds a Link_WhatsApp for a phone with 12 or 13 digits, THE Portal_Visitantes SHALL use the digits unchanged.
4. WHEN a Usuário activates a Link_WhatsApp, THE Portal_Visitantes SHALL open it in a new tab or in the WhatsApp app.

### Requirement 8: Tags

**User Story:** Como Gestor, quero etiquetar visitantes com tags, para separar e filtrar grupos de pessoas (por exemplo, "jovem", "casal", "evento de Páscoa").

#### Acceptance Criteria

1. WHEN a Gestor creates a Tag with a non-empty name and a color, THE API_Visitantes SHALL add it to the Organização's Tag catalog.
2. IF a Tag name repeats another Tag name of the same Organização, ignoring case, THEN THE API_Visitantes SHALL reject it.
3. WHEN a Gestor renames or recolors a Tag, THE Portal_Visitantes SHALL show the new name and color on every Visitante that has it.
4. WHEN a Gestor deletes a Tag, THE API_Visitantes SHALL remove it from every Visitante and from the catalog.
5. WHEN a Usuário allowed to edit a Visitante applies or removes Tags from the catalog, THE API_Visitantes SHALL save the Visitante's Tags.
6. THE Portal_Visitantes SHALL show the Tags of each Visitante on its card in the board.
7. IF an Acolhedor tries to create, rename, recolor or delete a Tag of the catalog, THEN THE API_Visitantes SHALL reject the action as forbidden.

### Requirement 9: Visibilidade e edição por perfil

**User Story:** Como Gestor, quero que cada Acolhedor veja e altere apenas o que é dele, para proteger os dados das pessoas e evitar alterações indevidas.

#### Acceptance Criteria

1. WHILE the Usuário is a Gestor, THE API_Visitantes SHALL return all Visitantes of the Organização.
2. WHILE the Usuário is an Acolhedor, THE API_Visitantes SHALL return only the Visitantes whose Responsável is that Acolhedor.
3. WHILE the Usuário is an Acolhedor, THE API_Visitantes SHALL allow moving between Etapas, and adding Anotações to, the Visitantes whose Responsável is that Acolhedor.
4. WHILE the Usuário is an Acolhedor, THE API_Visitantes SHALL allow editing the registration data and Tags only of the Visitantes that the Acolhedor created and of which the Acolhedor is the Responsável.
5. IF an Acolhedor tries to read, move, edit or annotate a Visitante whose Responsável is another Usuário or is empty, THEN THE API_Visitantes SHALL respond as if the Visitante did not exist.
6. IF an Acolhedor tries to change the Responsável of a Visitante, THEN THE API_Visitantes SHALL reject the change as forbidden.
7. IF an Acolhedor tries to delete a Visitante, THEN THE API_Visitantes SHALL reject the action as forbidden.
8. WHEN a Gestor deletes a Visitante after confirming, THE API_Visitantes SHALL delete the Visitante with its Anotações and Eventos_de_Histórico.
9. WHEN a Gestor changes the Responsável of a Visitante, THE API_Visitantes SHALL record an Evento_de_Histórico with the previous and new Responsável.
10. THE Portal_Visitantes SHALL hide actions that the Usuário's Perfil cannot perform.

### Requirement 10: Quadro kanban e movimentação

**User Story:** Como Usuário, quero ver os visitantes em colunas por etapa e movê-los facilmente, para acompanhar o fluxo de integração.

#### Acceptance Criteria

1. WHEN a Usuário opens a Workflow, THE Portal_Visitantes SHALL show its Etapas in order as columns, each with the Visitantes the Usuário can see and their count.
2. THE Portal_Visitantes SHALL show on each Visitante card the name, phone with Link_WhatsApp, Tags, Responsável and the number of days in the current Etapa.
3. WHEN a Usuário drags a Visitante card to another column on a desktop screen, THE Portal_Visitantes SHALL request the Movimentação to that Etapa.
4. THE Portal_Visitantes SHALL offer buttons to move a Visitante to the previous and next Etapa, and an Etapa selector in the Visitante details, so that Movimentação works on touch screens.
5. WHEN the API_Visitantes accepts a Movimentação, THE API_Visitantes SHALL update the Etapa, reset the date of entry in the Etapa and record an Evento_de_Histórico with origin and destination Etapa names.
6. IF the API_Visitantes rejects a Movimentação, THEN THE Portal_Visitantes SHALL return the card to the original Etapa and show the error message.
7. WHEN a Usuário requests a Movimentação to the Etapa the Visitante is already in, THE API_Visitantes SHALL keep the Visitante unchanged and record no Evento_de_Histórico.
8. WHILE a Visitante is Atrasado, THE Portal_Visitantes SHALL highlight its card with an "Atrasado" label.
9. WHEN a Usuário applies the board filters by name, Tag, Responsável or Atrasado, THE Portal_Visitantes SHALL show only the matching Visitantes.
10. WHILE the Usuário is an Acolhedor, THE Portal_Visitantes SHALL NOT offer the Responsável filter.

### Requirement 11: Anotações e histórico

**User Story:** Como Acolhedor, quero registrar e corrigir minhas anotações e marcar quando fiz um contato, para manter um histórico confiável do acompanhamento.

#### Acceptance Criteria

1. WHEN a Usuário allowed to annotate a Visitante submits a non-empty text of up to 2000 characters, THE API_Visitantes SHALL add the Anotação with author and date.
2. WHERE the Usuário marks the Anotação as contact performed and chooses a channel, THE API_Visitantes SHALL store it as a Registro_de_Contato with that channel.
3. WHEN the author of an Anotação edits its text or its contact marking, THE API_Visitantes SHALL save the new content, keep the original creation date and record the edit date.
4. IF a Usuário who is not the author tries to edit an Anotação, THEN THE API_Visitantes SHALL reject the edit as forbidden.
5. THE Portal_Visitantes SHALL show "editada" with the edit date on every edited Anotação.
6. WHEN a Usuário opens a Visitante's details, THE Portal_Visitantes SHALL show the Anotações and Eventos_de_Histórico in reverse chronological order with author and date.
7. THE Portal_Visitantes SHALL show the edit action only on the Anotações authored by the current Usuário.

### Requirement 12: Importação de planilha

**User Story:** Como Gestor, quero importar uma planilha com nome, telefone e endereço, para cadastrar muitos visitantes de uma vez.

#### Acceptance Criteria

1. WHERE the Usuário is a Gestor, THE Portal_Visitantes SHALL offer spreadsheet import of CSV and XLSX files.
2. THE Importador_Planilha SHALL read the first sheet of the file and use the first row as the header.
3. THE Importador_Planilha SHALL map the columns "nome", "telefone" and "endereço", ignoring case, accents and surrounding spaces, and SHALL ignore any other column.
4. IF the header has no "nome" column or no "telefone" column, THEN THE Importador_Planilha SHALL reject the file and list the missing columns.
5. IF the file is larger than 5 MB or has more than 2000 data rows, THEN THE Importador_Planilha SHALL reject the file and state the limit.
6. WHEN a valid file is read, THE Portal_Visitantes SHALL show a preview with each row classified as valid, invalid with its reason, or possible duplicate, before anything is saved.
7. THE Importador_Planilha SHALL classify as invalid a row with empty name or with a phone outside the accepted format.
8. THE Importador_Planilha SHALL classify as possible duplicate a row whose phone already belongs to a Visitante of the destination Workflow or to an earlier row of the same file.
9. WHEN the Gestor confirms the import choosing a destination Workflow and Etapa, and optionally a Responsável and Tags, THE API_Visitantes SHALL create one Visitante per valid row with those choices.
10. WHERE the Gestor chooses to include possible duplicates, THE API_Visitantes SHALL also create Visitantes for the rows classified as possible duplicate.
11. THE API_Visitantes SHALL never create Visitantes from rows classified as invalid.
12. WHEN an import finishes, THE Portal_Visitantes SHALL show how many Visitantes were created and how many rows were skipped, by reason.
13. WHEN an import creates Visitantes, THE API_Visitantes SHALL record a creation Evento_de_Histórico for each one indicating origin "importação de planilha".
14. IF the import is interrupted by an error, THEN THE API_Visitantes SHALL keep no partially created Visitantes from that import.
15. IF an Acolhedor tries to import a spreadsheet, THEN THE API_Visitantes SHALL reject the action as forbidden.

### Requirement 13: Relatórios

**User Story:** Como Gestor, quero uma página de relatórios com gráficos consolidados dos workflows, para monitorar engajamento, retorno e eficiência dos contatos.

#### Acceptance Criteria

1. THE Portal_Visitantes SHALL provide a Módulo_Relatórios subpage accessible to Gestores and Acolhedores.
2. WHILE the Usuário is a Gestor, THE Módulo_Relatórios SHALL consolidate data of all Visitantes of the Organização.
3. WHILE the Usuário is an Acolhedor, THE Módulo_Relatórios SHALL consolidate only Visitantes whose Responsável is that Acolhedor and Registros_de_Contato and Movimentações that the Acolhedor performed.
4. THE Módulo_Relatórios SHALL offer filters by Workflow, Tag and Período, where Período can be week, month, year or custom date range.
5. WHILE the Usuário is a Gestor, THE Módulo_Relatórios SHALL also offer a filter by Responsável.
6. WHEN the Usuário changes any filter, THE Módulo_Relatórios SHALL recalculate every indicator and chart using only the data that matches all active filters.
7. THE Módulo_Relatórios SHALL show the number of participants, meaning the count of distinct Visitantes matching the filters, and the count of new Visitantes registered in the Período.
8. THE Módulo_Relatórios SHALL show the current number of Visitantes per Etapa of the selected Workflow.
9. THE Módulo_Relatórios SHALL show the number of Movimentações in the Período grouped by Status_de_Movimentação.
10. THE Módulo_Relatórios SHALL show a chart of new Visitantes per sub-period (day for week, week for month, month for year or custom range).
11. THE Módulo_Relatórios SHALL show the return rate, defined as the percentage of Visitantes registered in the Período that reached an Etapa of position greater than the first Etapa.
12. THE Módulo_Relatórios SHALL show the integration rate, defined as the percentage of Visitantes registered in the Período that reached an Etapa of type concluído, and the dropout rate, defined likewise for type encerrado.
13. THE Módulo_Relatórios SHALL show contact efficiency as: number of Registros_de_Contato in the Período, median time between registration and first Registro_de_Contato, and percentage of Visitantes with a first Registro_de_Contato within 7 days of registration.
14. THE Módulo_Relatórios SHALL show the average number of days that Visitantes stayed in each Etapa, computed from Movimentações.
15. THE Módulo_Relatórios SHALL show the current number of Atrasado Visitantes.
16. WHILE the Usuário is a Gestor, THE Módulo_Relatórios SHALL show a per-Responsável table with assigned Visitantes, Registros_de_Contato, Movimentações and Atrasado Visitantes.
17. IF no data matches the filters, THEN THE Módulo_Relatórios SHALL show an empty-state message instead of empty charts.
18. WHEN the same filters are applied to the same data, THE Módulo_Relatórios SHALL produce the same values.

### Requirement 14: Migração dos dados da v1

**User Story:** Como Operador_Plataforma, quero copiar os workflows e visitantes já cadastrados no Pastoreio para o novo sistema, para que ninguém perca o acompanhamento feito até agora.

#### Acceptance Criteria

1. THE Ferramenta_Migração SHALL offer a dry-run mode that reports what would be copied without writing anything.
2. WHEN the Ferramenta_Migração runs, THE Ferramenta_Migração SHALL copy the v1 Workflows, Etapas, Visitantes, Anotações and Eventos_de_Histórico of each Pastoreio organização into a corresponding Organização of the Sistema_Visitantes.
3. THE Ferramenta_Migração SHALL create a Gestor account for each Pastoreio coordenador and an Acolhedor account for each Pastoreio líder or secretário who created or appears in v1 data, all pending invitation.
4. THE Ferramenta_Migração SHALL set as Responsável of each migrated Visitante the migrated account of its v1 creator when the creator was a líder or secretário, and no Responsável otherwise.
5. THE Ferramenta_Migração SHALL preserve the original dates of creation, of entry in the current Etapa and of every Anotação and Evento_de_Histórico.
6. WHEN the Ferramenta_Migração finishes, THE Ferramenta_Migração SHALL report the counts per entity in the source and in the destination.
7. WHEN the Ferramenta_Migração runs again over records already migrated, THE Ferramenta_Migração SHALL not duplicate them.
8. THE Ferramenta_Migração SHALL only read the Pastoreio database and SHALL NOT modify it.

### Requirement 15: Saída do módulo do Pastoreio

**User Story:** Como Operador_Plataforma, quero retirar o módulo Visitantes do Pastoreio depois de validar a migração, para manter um único lugar de acompanhamento.

#### Acceptance Criteria

1. WHEN the module is removed from the Pastoreio, THE Pastoreio SHALL stop showing the Visitantes menu entries and pages for líderes, secretários and coordenadores.
2. WHEN a Usuário opens a former Visitantes address of the Pastoreio, THE Pastoreio SHALL redirect to the Portal_Visitantes.
3. WHEN the module is removed from the Pastoreio, THE Pastoreio SHALL reject requests to the former Visitantes API routes.
4. THE Pastoreio SHALL keep the v1 tables and data until the Operador_Plataforma confirms their deletion in a separate step.
5. THE Pastoreio SHALL keep the existing automatic visitor funnel unchanged.

### Requirement 16: Segurança, privacidade e backup

**User Story:** Como Operador_Plataforma, quero proteger os dados pessoais dos visitantes e conseguir recuperá-los, para cumprir a LGPD e não perder informações.

#### Acceptance Criteria

1. THE API_Visitantes SHALL verify authentication and Perfil permissions on every request, independently of what the Portal_Visitantes shows.
2. THE API_Visitantes SHALL validate the type and size of every input field and reject invalid input with a message in Portuguese.
3. THE API_Visitantes SHALL NOT write passwords, session tokens, phones, e-mails or addresses to logs.
4. THE Sistema_Visitantes SHALL encrypt stored data at rest and in transit.
5. THE Sistema_Visitantes SHALL keep restorable backups of the data with at least 30 days of point-in-time or daily recovery.
6. WHEN a Gestor deletes a Visitante, THE Sistema_Visitantes SHALL remove its personal data from the active database.
7. THE Sistema_Visitantes SHALL keep secrets only in a managed secret store or environment configuration, never in the repository.
