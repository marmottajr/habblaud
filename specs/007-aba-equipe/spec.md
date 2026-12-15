# Feature Specification: aba "Equipe" para o administrador

**Feature Branch**: `feat/equipe-aba-equipe`
**Created**: 2026-12-15
**Status**: Draft
**Input**: o dono quer ver, no escritório, o que está com as outras pessoas da equipe e o que elas pediram aos agentes;
as Pendências mostram só o que envolve a própria pessoa. O botão fica no lugar de "Cidade dos projetos".

## User Scenarios & Testing

### User Story 1 - Ver o que está com a equipe (Priority: P1)

O administrador abre "Equipe" e vê, por pessoa, as tarefas abertas atribuídas a ela ("Com Carlos") e as tarefas que
ela pediu a agentes e ainda não terminaram ("Carlos pediu", com o agente). Clicar abre a conversa da tarefa, só para
ler, com o link para o Paperclip.

**Independent Test**: com uma tarefa aberta atribuída ao Carlos e outra criada por ele para um agente, o Igor vê as
duas na Equipe; o Carlos não vê o botão.

**Acceptance Scenarios**:

1. **Given** uma tarefa `todo` atribuída ao Carlos, **When** o Igor abre Equipe, **Then** ela aparece como "Com Carlos".
2. **Given** uma tarefa criada pelo Carlos para o Henrique, em `in_review`, **When** o Igor abre Equipe, **Then** ela
   aparece como "Carlos pediu", com "Henrique".
3. **Given** a tarefa concluída ou cancelada, **When** a lista é lida de novo, **Then** ela sai.
4. **Given** uma pessoa operadora (não administradora), **When** abre o escritório, **Then** não há botão Equipe e o
   pedido direto da visão é recusado.

### Edge Cases

- Tarefas do próprio administrador não entram (já estão nas Pendências dele).
- Pessoa sem chave ligada não aparece (não há como saber quem ela é no Paperclip).
- Empresa que o administrador não pode ver na ACL fica de fora.

## Requirements

- **FR-001**: Visão `team` das pendências, só para quem é `admin` na conta da empresa; lida com a chave do próprio
  administrador.
- **FR-002**: Por pessoa com chave ligada (menos ele mesmo): abertas (`todo`, `in_progress`, `blocked`, `in_review`)
  atribuídas a ela, e abertas criadas por ela e atribuídas a agente. Até 50 de cada por pessoa.
- **FR-003**: Detalhe só leitura (sem concluir, aprovar, comentar ou responder).
- **FR-004**: No modo equipe, o botão "Cidade dos projetos" dá lugar a "Equipe", visível só ao administrador.
- **FR-005**: Nada disso entra no snapshot ou na transmissão.

## Success Criteria

- **SC-001**: O dono acompanha pelo escritório tudo o que está aberto com a equipe, sem abrir o Paperclip.
- **SC-002**: Quem não é administrador não vê nem consegue ler a visão.

## Assumptions

- Leitura só: agir continua nas Pendências de quem recebeu ou no Paperclip.
- A cidade dos projetos não tem uso no modo equipe (as salas são setores, não pastas).
