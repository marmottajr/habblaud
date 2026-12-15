# Feature Specification: Ações no Paperclip pelo escritório da equipe (v2)

**Feature Branch**: `feat/equipe-acoes`
**Created**: 2026-12-14
**Status**: Draft
**Input**: User description: "Tudo o que o Habblaud faz hoje com as sessões do Claude Code, quero fazer com os
agentes do Paperclip." (Primeiro pedido incluía o OpenBot; o OpenBot ficou de fora desta versão.)

## Contexto

A v1 (`specs/001-modo-central-equipe/`) mostra os agentes do Paperclip e do OpenBot num escritório central, só
leitura. No Habblaud original, as ações sobre uma sessão do Claude Code (responder pedido, mandar mensagem, abrir
agente novo, terminal) funcionam porque o servidor roda na mesma máquina que o agente e fala com o processo dele.

Os agentes do Paperclip não são sessões interativas: o Paperclip roda execuções por agente e guarda aprovações,
issues e comentários. Por isso, na v2, cada ação do escritório sobre um agente do Paperclip vira a ação equivalente
**na API do Paperclip**, nunca uma conversa direta com o processo do agente. Os agentes do OpenBot continuam como na
v1: visíveis, sem ações.

### Mapa dos recursos

| Recurso do Habblaud (sessão do Claude Code) | Agente do Paperclip |
|---|---|
| Ver agente, status e atividade | v1 |
| "Precisa de você": aprovar permissão | aprovação do Paperclip: aprovar, rejeitar, pedir revisão |
| "Precisa de você": responder pergunta | comentário na aprovação |
| Mandar mensagem | comentário na issue atual e acordar o agente |
| Novo agente (pedir trabalho) | issue nova atribuída ao agente |
| Encerrar agente | pausar e retomar o agente; cancelar a execução |
| Meu dia e Timelapse | recorte por usuário |
| Notificação no celular | recorte por usuário |
| Terminal, "assumir" sessão | sem equivalente |
| Trocar modelo, entregas, cidade dos projetos, ditado | fora da v2 |

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Responder as aprovações do Paperclip (Priority: P1)

Um agente do Paperclip abre uma aprovação para o conselho (por exemplo, contratar um agente ou seguir uma
estratégia). O operador vê o pedido no escritório, junto do agente que pediu, com o detalhe, e aprova, rejeita ou
pede revisão com um comentário. O agente continua.

**Why this priority**: é o motivo do pedido: o que aparece no inbox precisa ser resolvido sem sair do escritório.

**Independent Test**: provocar uma aprovação pendente no Paperclip, responder pelo escritório e ver o Paperclip
registrar a decisão.

**Acceptance Scenarios**:

1. **Given** uma aprovação pendente, **When** o escritório atualiza, **Then** o agente que pediu aparece como
   "precisa de você" e o pedido mostra tipo, resumo e detalhe.
2. **Given** uma aprovação pendente, **When** o operador aprova, rejeita ou pede revisão, **Then** o Paperclip
   registra a decisão e o pedido sai do escritório em até 15 segundos.
3. **Given** um comentário escrito pelo operador, **When** ele responde, **Then** o comentário fica na aprovação.
4. **Given** um usuário só com permissão de ver, **When** ele abre o pedido, **Then** ele vê o pedido mas não
   consegue responder, nem pela página nem chamando o servidor direto.
5. **Given** a aprovação já foi resolvida no Paperclip, **When** o operador responde pelo escritório, **Then** o
   escritório mostra que já foi resolvida e atualiza.

---

### User Story 2 - Mandar mensagem e pedir trabalho (Priority: P1)

O operador clica num agente e manda uma mensagem ("revise o contrato antes de seguir"). A mensagem vira comentário
na issue em que o agente trabalha e o agente é acordado para ler. Pelo "Novo agente", o operador escolhe um agente
do Paperclip e descreve o trabalho: vira uma issue nova atribuída a ele, e ele é acordado.

**Why this priority**: é a segunda ação mais usada do Habblaud e dá controle real sobre os agentes.

**Independent Test**: mandar uma mensagem a um agente trabalhando e pedir trabalho novo a um ocioso; ver o
comentário, a issue e as execuções novas no Paperclip.

**Acceptance Scenarios**:

1. **Given** um agente trabalhando numa issue, **When** o operador manda uma mensagem, **Then** ela aparece como
   comentário na issue e o agente recebe uma execução nova.
2. **Given** um agente sem issue em andamento, **When** o operador manda uma mensagem, **Then** o escritório
   oferece criar uma issue com ela.
3. **Given** o operador pede trabalho novo com título e descrição, **When** confirma, **Then** a issue é criada na
   empresa do agente, atribuída a ele, e o agente acorda.
4. **Given** um clique duplo ou nova tentativa, **When** a mensagem é enviada, **Then** o comentário ou a issue é
   criado uma vez só.

---

### User Story 3 - Controlar o agente (Priority: P2)

O administrador pausa e retoma um agente ou cancela uma execução que saiu do rumo.

**Why this priority**: substitui o "encerrar agente" do Habblaud, mas é menos frequente e mais arriscado.

**Independent Test**: pausar, retomar e cancelar a execução de um agente pelo escritório.

**Acceptance Scenarios**:

1. **Given** um agente ativo, **When** o administrador pausa, **Then** o personagem sai do escritório; **When** ele
   retoma, **Then** o personagem volta.
2. **Given** uma execução em andamento, **When** o administrador cancela, **Then** o agente fica ocioso.
3. **Given** um operador (não administrador), **When** ele procura essas ações, **Then** elas não aparecem e o
   servidor recusa se chamadas direto.

---

### User Story 4 - Meu dia, Timelapse e notificações por usuário (Priority: P2)

Cada usuário vê "Meu dia" e o Timelapse só com os agentes das contas liberadas para ele, e recebe no celular só os
avisos de "precisa de você" desses agentes.

**Why this priority**: completa a experiência do Habblaud, que na v1 esconde esses recursos.

**Independent Test**: com dois usuários de contas diferentes, comparar o "Meu dia" e as notificações de cada um.

**Acceptance Scenarios**:

1. **Given** um usuário só do Paperclip, **When** ele abre "Meu dia", **Then** os números e a lista só contam
   agentes do Paperclip.
2. **Given** um agente do Paperclip abre uma aprovação, **When** o aviso sai, **Then** só os usuários com a conta do
   Paperclip liberada recebem a notificação.

---

### Edge Cases

- Dois operadores respondem a mesma aprovação ao mesmo tempo: só a primeira resposta vale; a outra recebe "já
  resolvida".
- A chave do Paperclip perde a permissão de escrita: as ações mostram o erro, a leitura continua.
- O Paperclip fora do ar: a ação falha com aviso, sem repetir sozinha, e o texto digitado não se perde.
- Aprovação com texto sensível: aparece mascarada, como no Habblaud original.
- Permissão do usuário retirada com a página aberta: a próxima ação é recusada.
- Agente pausado ou removido entre abrir a caixa e enviar: a ação é recusada com o motivo.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: O escritório MUST mostrar as aprovações pendentes do Paperclip junto do agente que pediu, com tipo,
  resumo e detalhe mascarado.
- **FR-002**: Operadores MUST poder aprovar, rejeitar ou pedir revisão de uma aprovação, com comentário opcional,
  com o efeito igual ao da resposta dada no Paperclip.
- **FR-003**: Operadores MUST poder mandar mensagem a um agente, que vira comentário na issue em andamento e acorda
  o agente.
- **FR-004**: Operadores MUST poder pedir trabalho novo a um agente: issue nova, atribuída a ele, e o agente acordado.
- **FR-005**: Administradores MUST poder pausar, retomar e cancelar a execução de um agente.
- **FR-006**: Cada usuário MUST ter um papel por conta (cada empresa do Paperclip é uma conta): ver, operar ou
  administrar. Quem só vê MUST não conseguir
  nenhuma ação, nem chamando o servidor direto.
- **FR-007**: Toda ação MUST ficar registrada com quem fez, quando, em qual agente, o tipo de ação e o resultado.
  O texto de mensagens e comentários MUST não ir ao registro.
- **FR-008**: Ações MUST ser aceitas só de páginas do próprio escritório (proteção contra requisição forjada) e com
  um limite por usuário.
- **FR-009**: Uma mesma ação do usuário (clique duplo, nova tentativa) MUST ter efeito uma vez só.
- **FR-010**: O comentário ou a issue criada pelo escritório MUST indicar, no texto, que veio do escritório, com o
  código da ação; quem fez fica só no registro do escritório (sem email no Paperclip).
- **FR-011**: "Meu dia", Timelapse e notificações MUST considerar só as contas liberadas para cada usuário.
- **FR-012**: Agentes do OpenBot MUST continuar como na v1: visíveis e sem ações.
- **FR-014**: Aprovações de alto impacto (contratar ou desligar agente, orçamento) e tipos desconhecidos MUST exigir
  papel de administrador.
- **FR-015**: O alvo de cada ação MUST ser resolvido no servidor a partir do que o usuário já pode ver; ids enviados
  pela página que não estejam no recorte dele MUST ser recusados.
- **FR-013**: Terminal, "assumir" sessão, cidade dos projetos e ditado MUST continuar desligados no modo equipe.

### Key Entities

- **Papel**: o que um usuário pode fazer numa conta (empresa do Paperclip): ver, operar ou administrar. Fica no
  mesmo arquivo de permissões da v1; o mesmo usuário pode operar uma empresa e só ver outra.
- **Aprovação pendente**: pedido de um agente do Paperclip ao conselho, com tipo, resumo, detalhe e agente.
- **Ação**: o que um usuário mandou fazer (responder, mensagem, trabalho novo, controle), com o resultado.
- **Registro de ações**: a lista das ações, guardada no servidor central, sem o texto digitado.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Uma aprovação pendente aparece no escritório em até 15 segundos e sai até 15 segundos depois de
  respondida.
- **SC-002**: 100% das aprovações pendentes que a chave do escritório pode decidir podem ser respondidas pelo
  escritório.
- **SC-003**: 100% das ações ficam no registro com autor e resultado; 0 registros contêm o texto digitado.
- **SC-004**: Usuário só com papel de ver não consegue nenhuma ação em nenhum teste, pela página ou direto no servidor.
- **SC-005**: Uma mensagem ou pedido de trabalho mandado pelo escritório cria um comentário ou uma issue só, mesmo
  com clique duplo ou nova tentativa.

## Assumptions

- O Paperclip roda na mesma VM do escritório e aceita, pela API, decidir aprovações, comentar em aprovações e
  issues, criar issues, acordar, pausar e retomar agentes e cancelar execuções, com uma chave do conselho por pessoa,
  com permissão de escrita guardada só na VM.
- Cada pessoa age com a chave do Paperclip da própria conta: lá aparece o nome dela, o agente roda com a conta de IA
  dela e as permissões do Paperclip também valem. Quem não ligou a conta só vê. A chave que só lê é outra, de um
  usuário Viewer. (Decisão de 2026-12-14: uma chave única do escritório escondia o autor e o Paperclip parava a tarefa
  por não haver conta de IA para aquele usuário.)
- Ações em agentes do OpenBot (ficam para uma versão própria).
- Terminal, "assumir" sessão e encerrar processo: os agentes rodam dentro do Paperclip.
- Criar ou apagar agentes, mudar instruções, permissões, modelo ou orçamento dos agentes.
- Entregas, cidade dos projetos, ditado e anexos.
