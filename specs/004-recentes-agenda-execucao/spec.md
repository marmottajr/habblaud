# Feature Specification: Recentes, Agenda e Execução no escritório da equipe

**Feature Branch**: `feat/equipe-recentes-agenda`

**Created**: 2026-12-15

**Status**: Draft

**Input**: "ou podemos trocar esses botões por outras funções que funcionam e aumentam a produtividade" — escolha:
"Recentes, Agenda e Execução".

## Contexto

No modo equipe três botões do Habblaud não funcionam: "Meu dia" e o timelapse (o servidor da equipe não guarda o
histórico do dia) e "Abrir terminal" (agente do Paperclip não tem sessão de terminal no escritório). Eles dão lugar a três
funções que o Paperclip já oferece pela API, sempre com a chave da própria pessoa e só nas empresas que o escritório
libera para ela. Fora do modo equipe nada muda.

## User Scenarios & Testing

### User Story 1 - Recentes: rever e retomar o que terminou (Priority: P1)

A pessoa abre "Recentes" e vê as tarefas concluídas mais recentes (título, agente, quando terminou). Abre uma, lê a
conversa, baixa os anexos e, se precisar de ajuste, comenta com arquivos: o comentário reabre a tarefa com o agente.

**Why this priority**: era o que a pessoa esperava no card do agente; sem isso o resultado só se vê no Paperclip.

**Independent Test**: com uma tarefa concluída atribuída a um agente, ela aparece em Recentes; um comentário a reabre no
Paperclip em nome da pessoa.

**Acceptance Scenarios**:

1. **Given** tarefas concluídas nas empresas liberadas, **When** abre Recentes, **Then** vê as mais recentes primeiro, só
   das empresas liberadas para ela e que a chave dela alcança.
2. **Given** uma tarefa da lista, **When** a abre, **Then** lê descrição, comentários e anexos como nas pendências.
3. **Given** papel de operador, **When** comenta, **Then** o escritório avisa antes que o comentário reabre a tarefa, e
   depois a tarefa sai da lista.
4. **Given** papel de leitor, **When** abre uma tarefa, **Then** lê mas não comenta.

### User Story 2 - Agenda: o que vai rodar sozinho (Priority: P2)

A pessoa abre "Agenda" e vê as próximas execuções das rotinas do Paperclip em ordem de horário: quando, qual rotina, de
qual agente, como se repete e como foi a última vez. Pode mandar uma rotina rodar agora. No card do agente aparece a
próxima rotina dele.

**Why this priority**: pedido direto ("mostrar as próximas tarefas agendadas"); hoje só se vê no Paperclip.

**Independent Test**: uma rotina ativa com horário aparece na Agenda com o próximo horário igual ao do Paperclip.

**Acceptance Scenarios**:

1. **Given** rotinas ativas com horário, **When** abre a Agenda, **Then** vê as próximas execuções em ordem, separadas
   por dia.
2. **Given** uma rotina pausada, **When** abre a Agenda, **Then** ela aparece marcada como pausada, sem horário.
3. **Given** papel de operador, **When** manda rodar agora, **Then** o Paperclip abre a execução em nome dela; sem
   permissão no Paperclip, o escritório mostra a recusa.
4. **Given** o card de um agente com rotina, **When** o abre, **Then** vê a próxima rotina dele.

### User Story 3 - Execução: o que o agente está fazendo agora (Priority: P3)

No card do agente, "Ver execução" abre o que ele está fazendo na execução atual (ou na última): o texto que ele escreve,
as ferramentas que usa e o resultado, atualizando enquanto roda.

**Why this priority**: substitui o terminal; serve para notar cedo quando o agente foi pelo caminho errado.

**Independent Test**: com um agente rodando, a janela mostra as ferramentas e o texto aparecendo em poucos segundos.

**Acceptance Scenarios**:

1. **Given** um agente rodando, **When** abre a execução, **Then** vê texto e ferramentas e a lista cresce sozinha.
2. **Given** um agente parado, **When** abre a execução, **Then** vê a última execução, com o resultado e a hora.
3. **Given** um agente de empresa não liberada, **When** pede a execução, **Then** o escritório responde como se o agente
   não existisse.

### Edge Cases

- Pessoa sem conta do Paperclip ligada: as três janelas mostram o aviso de como ligar, sem erro.
- Chave que não alcança a empresa: a empresa não entra nas listas.
- Paperclip fora do ar: aviso de erro, com a hora da última leitura que deu certo.
- Log muito grande: o escritório lê em pedaços e mostra só o final (as últimas centenas de eventos).
- Saída das ferramentas (conteúdo de arquivos, respostas de API) não aparece: só o nome e o estado da ferramenta.

## Requirements

### Functional Requirements

- **FR-001**: No modo equipe, os botões "Meu dia" e timelapse e o "Abrir terminal" do card dão lugar a Agenda, Recentes e
  "Ver execução"; os atalhos M, a do timelapse e T abrem as funções novas.
- **FR-002**: Recentes lista até 50 tarefas concluídas por empresa liberada, das mais recentes, lidas com a chave da
  pessoa.
- **FR-003**: Abrir, baixar anexos e comentar em Recentes seguem as regras das pendências (spec 003): papel, origem,
  limite de pedidos, registro de ações, estado conferido antes de agir.
- **FR-004**: A Agenda lista as rotinas das empresas liberadas com o próximo horário, a repetição, o agente e a última
  execução; "Rodar agora" só para operador, com registro de ação.
- **FR-005**: "Ver execução" mostra a execução atual ou a última do agente, sem a saída das ferramentas, atualizando a
  cada poucos segundos enquanto roda e só com a janela aberta.
- **FR-006**: Nada disso entra no snapshot nem na transmissão: cada pessoa pede e recebe só o seu.
- **FR-007**: Todo texto novo passa por `tr()`, com tradução nos idiomas do projeto.

### Key Entities

- **Tarefa concluída**: referência opaca, título, identificador, agente, hora de conclusão.
- **Rotina agendada**: referência opaca, título, agente, próximo horário, repetição, pausada, última execução.
- **Evento da execução**: texto do agente, ferramenta (nome e estado), resultado, aviso do Paperclip.

## Success Criteria

- **SC-001**: A pessoa encontra e reabre com comentário uma tarefa concluída sem sair do escritório.
- **SC-002**: As próximas rotinas e os horários batem com os do Paperclip.
- **SC-003**: O texto de um agente rodando aparece na janela em até 5 segundos.
- **SC-004**: Duas pessoas com acessos diferentes não veem rotina, tarefa ou execução uma da outra fora do que cada uma
  tem liberado.

## Assumptions

- O Paperclip ordena as tarefas por atualização; concluídas mais recentes vêm primeiro com `sortField=updated`.
- Rodar uma rotina exige permissão de gestão da rotina no Paperclip; o escritório não amplia isso.
- O registro da execução (`/heartbeat-runs/:id/log`) é JSONL com pedaços de saída e eventos `acpx.*` do adaptador.
- O que a chave de um membro (não dono) lê de rotinas e execuções só se confirma com a conta dele ligada.
