# Feature Specification: Ações pelo escritório da equipe (v2)

**Feature Branch**: `feat/equipe-acoes`
**Created**: 2026-12-14
**Status**: Draft
**Input**: User description: "Tudo o que o Habblaud faz hoje com as sessões do Claude Code, quero fazer com os
agentes do Paperclip e do OpenBot."

## Contexto

A v1 (`specs/001-modo-central-equipe/`) mostra os agentes do Paperclip e do OpenBot num escritório central, só
leitura. No Habblaud original, as ações sobre uma sessão do Claude Code (responder pedido de permissão ou pergunta,
mandar mensagem, abrir agente novo, terminal) funcionam porque o servidor roda na mesma máquina que o agente e fala
com o processo dele por hooks e pseudo-terminal.

Os agentes do Paperclip e do OpenBot não são sessões interativas: cada sistema é dono dos seus processos. O
Paperclip roda execuções por agente e guarda aprovações, issues e comentários; o OpenBot roda o Claude Code em modo
SDK e trata ele mesmo as perguntas e aprovações. Por isso, na v2, cada ação do escritório vira a ação equivalente
**na interface oficial de cada sistema**, nunca uma conversa direta com o processo do agente.

### Mapa dos recursos

| Recurso do Habblaud (sessão do Claude Code) | Agente do Paperclip | Agente do OpenBot |
|---|---|---|
| Ver agente, status e atividade | v1 | v1 |
| "Precisa de você": aprovar permissão | aprovação do Paperclip (aprovar, rejeitar, pedir revisão) | aprovação pendente (aceitar, recusar) |
| "Precisa de você": responder pergunta | comentário na aprovação | pergunta pendente (opções ou texto) |
| Mandar mensagem | comentário na issue atual e acordar o agente | mensagem ao agente, com o andamento e a resposta |
| Novo agente (pedir trabalho) | issue nova atribuída ao agente | mensagem ou rotina ao agente escolhido |
| Encerrar agente | pausar e retomar o agente; cancelar a execução | nova conversa (limpa o contexto) |
| Trocar modelo | fora (configuração do Paperclip) | modelo, esforço e conta do agente |
| Entregas | fora da v2 | resposta de cada entrega de mensagem |
| Meu dia e Timelapse | recorte por usuário | recorte por usuário |
| Notificação no celular | recorte por usuário | recorte por usuário |
| Terminal, "assumir" sessão | sem equivalente | sem equivalente |
| Cidade dos projetos, ditado | fora da v2 | fora da v2 |

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Responder quem precisa de você (Priority: P1)

Um agente do OpenBot para esperando uma aprovação (por exemplo, rodar um comando) ou uma resposta de múltipla
escolha; ou um agente do Paperclip abre uma aprovação para o conselho. O operador vê o pedido no escritório, com o
detalhe completo, e responde ali mesmo. O agente continua.

**Why this priority**: é o motivo do pedido: o que aparece no inbox precisa ser resolvido sem sair do escritório.

**Independent Test**: provocar uma aprovação pendente num agente do OpenBot e uma no Paperclip, responder as duas
pelo escritório e ver os agentes seguirem.

**Acceptance Scenarios**:

1. **Given** uma aprovação pendente de um agente do OpenBot, **When** o operador aceita no escritório, **Then** o
   agente continua e o pedido some do escritório em até 10 segundos.
2. **Given** uma pergunta com opções de um agente do OpenBot, **When** o operador escolhe uma opção, **Then** o
   agente recebe a resposta como se fosse dada no OpenBot.
3. **Given** uma aprovação do Paperclip, **When** o operador aprova, rejeita ou pede revisão com um comentário,
   **Then** o Paperclip registra a decisão e o escritório mostra o novo estado.
4. **Given** um pedido que só o dono pode responder, ou uma pergunta secreta, **When** ele aparece, **Then** o
   escritório mostra o pedido sem os botões e indica que a resposta é no próprio sistema.
5. **Given** um usuário só com permissão de ver, **When** ele abre o pedido, **Then** ele vê o pedido mas não
   consegue responder, nem pela página nem chamando o servidor direto.

---

### User Story 2 - Mandar mensagem e pedir trabalho (Priority: P1)

O operador clica num agente e manda uma mensagem ("revise o PR 12 antes de seguir"). No OpenBot, a mensagem entra
na fila do agente e o escritório mostra o andamento e a resposta final. No Paperclip, a mensagem vira comentário na
issue em que o agente trabalha e o agente é acordado para ler. Pelo "Novo agente", o operador escolhe um agente e
descreve o trabalho: no Paperclip vira uma issue nova atribuída a ele; no OpenBot, uma mensagem a ele.

**Why this priority**: é a segunda ação mais usada do Habblaud e dá controle real sobre os agentes.

**Independent Test**: mandar uma mensagem a um agente de cada sistema e ver a resposta (OpenBot) e o comentário e
a execução nova (Paperclip).

**Acceptance Scenarios**:

1. **Given** um agente do OpenBot com scripts locais liberados, **When** o operador manda uma mensagem, **Then** o
   escritório mostra "na fila", "trabalhando" e a resposta quando a entrega termina.
2. **Given** um agente do Paperclip trabalhando numa issue, **When** o operador manda uma mensagem, **Then** ela
   aparece como comentário na issue e o agente recebe uma execução nova.
3. **Given** um agente do Paperclip sem issue em andamento, **When** o operador pede trabalho novo, **Then** uma
   issue é criada, atribuída a ele, e o agente acorda.
4. **Given** um agente do OpenBot sem scripts locais liberados, **When** o operador abre o agente, **Then** o
   escritório explica que as ações dependem de liberar isso no OpenBot e não mostra a caixa de mensagem.
5. **Given** o limite de mensagens por hora do OpenBot atingido, **When** o operador manda outra, **Then** o
   escritório mostra o limite e não perde o texto digitado.

---

### User Story 3 - Controlar o agente (Priority: P2)

O administrador pausa e retoma um agente do Paperclip ou cancela uma execução que saiu do rumo. No OpenBot, ele
começa uma conversa nova (o agente esquece o contexto) ou troca o modelo e o esforço.

**Why this priority**: substitui o "encerrar agente" do Habblaud, mas é menos frequente e mais arriscado.

**Independent Test**: pausar e retomar um agente do Paperclip e limpar o contexto de um agente do OpenBot pelo
escritório.

**Acceptance Scenarios**:

1. **Given** um agente do Paperclip ativo, **When** o administrador pausa, **Then** o personagem sai do escritório
   e volta quando ele retoma.
2. **Given** uma execução em andamento, **When** o administrador cancela, **Then** o agente fica ocioso.
3. **Given** um agente do OpenBot trabalhando, **When** o administrador pede conversa nova, **Then** o escritório
   explica que só dá quando o agente estiver ocioso.
4. **Given** um operador (não administrador), **When** ele procura essas ações, **Then** elas não aparecem e o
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
2. **Given** um agente do OpenBot pede aprovação, **When** o aviso sai, **Then** só os usuários com a conta do
   OpenBot liberada recebem a notificação.

---

### Edge Cases

- Pedido respondido no próprio sistema enquanto estava aberto no escritório: a resposta do escritório é recusada e
  ele mostra que o pedido já foi resolvido.
- Dois operadores respondem o mesmo pedido ao mesmo tempo: só a primeira resposta vale; a outra recebe "já resolvido".
- O OpenBot reinicia: os pedidos pendentes antigos expiram; o escritório atualiza a lista em vez de repetir.
- A ponte com o OpenBot cai: os agentes continuam visíveis (v1) e as ações do OpenBot mostram "indisponível".
- A chave do Paperclip perde a permissão de escrita: as ações do Paperclip mostram o erro, a leitura continua.
- Mensagem repetida por um clique duplo ou nova tentativa: chega ao agente uma vez só.
- Texto de pedido de aprovação com segredo: aparece mascarado, como no Habblaud original.
- Permissão do usuário retirada com a página aberta: a próxima ação é recusada.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: O escritório MUST mostrar os pedidos pendentes de aprovação e de pergunta dos agentes do OpenBot e as
  aprovações pendentes do Paperclip, com o detalhe completo, mascarado como no Habblaud original.
- **FR-002**: Usuários com papel de operador ou acima MUST poder aceitar ou recusar aprovações e responder perguntas,
  com o efeito igual ao da resposta dada no próprio sistema.
- **FR-003**: Pedidos que só o dono pode responder, perguntas secretas e passos no navegador MUST aparecer sem
  resposta pelo escritório, com a indicação de responder no próprio sistema.
- **FR-004**: Operadores MUST poder mandar mensagem a um agente e acompanhar a entrega até o fim (OpenBot) ou ver o
  comentário e a execução nova (Paperclip).
- **FR-005**: Operadores MUST poder pedir trabalho novo a um agente escolhido.
- **FR-006**: Administradores MUST poder pausar, retomar e cancelar execuções no Paperclip e limpar o contexto e
  trocar modelo, esforço e conta no OpenBot.
- **FR-007**: Cada usuário MUST ter um papel por conta: ver, operar ou administrar. Quem só vê MUST não conseguir
  nenhuma ação, nem chamando o servidor direto.
- **FR-008**: Toda ação MUST ficar registrada com quem fez, quando, em qual agente, o tipo de ação e o resultado.
  O texto de mensagens e respostas MUST não ir ao registro.
- **FR-009**: Ações MUST ser aceitas só de páginas do próprio escritório (proteção contra requisição forjada) e com
  um limite por usuário.
- **FR-010**: Uma mensagem repetida pela mesma ação do usuário MUST chegar ao agente uma vez só.
- **FR-011**: Agentes do OpenBot sem scripts locais liberados MUST continuar visíveis, sem ações, com a explicação.
- **FR-012**: "Meu dia", Timelapse e notificações MUST considerar só as contas liberadas para cada usuário.
- **FR-013**: Terminal, "assumir" sessão, cidade dos projetos e ditado MUST continuar desligados no modo equipe.
- **FR-014**: Falha de um sistema (Paperclip ou OpenBot) MUST não afetar a leitura nem as ações do outro.

### Key Entities

- **Papel**: o que um usuário pode fazer numa conta: ver, operar ou administrar. Fica no mesmo arquivo de
  permissões da v1.
- **Pedido pendente**: aprovação ou pergunta de um agente, com origem (Paperclip ou OpenBot), agente, detalhe,
  opções e se dá para responder pelo escritório.
- **Ação**: o que um usuário mandou fazer (responder, mensagem, trabalho novo, controle), com o resultado.
- **Registro de ações**: a lista das ações, guardada no servidor central, sem o texto digitado.
- **Ponte do OpenBot**: o componente na VM do OpenBot que leva as ações do escritório à interface local do OpenBot.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Um pedido pendente aparece no escritório em até 10 segundos e some até 10 segundos depois de
  respondido.
- **SC-002**: 100% dos pedidos que o próprio sistema deixa responder por fora podem ser respondidos pelo escritório.
- **SC-003**: 100% das ações ficam no registro com autor e resultado; 0 registros contêm o texto digitado.
- **SC-004**: Usuário só com papel de ver não consegue nenhuma ação em nenhum teste, pela página ou direto no servidor.
- **SC-005**: Uma mensagem mandada pelo escritório chega ao agente uma vez só, mesmo com clique duplo ou nova
  tentativa.
- **SC-006**: Com o OpenBot fora do ar, o Paperclip continua 100% utilizável pelo escritório, e vice-versa.

## Assumptions

- O OpenBot oferece uma interface local oficial para scripts (mensagens, entregas, perguntas e aprovações
  pendentes, respostas, configurações e conversa nova), só na própria máquina e liberada agente por agente pelo
  dono. A v2 usa só ela; não usa interfaces internas nem a conta do usuário no OpenBot.
- O OpenBot responde a scripts como alguém que não é o dono: aprovações só do dono ficam no OpenBot.
- O OpenBot limita mensagens de scripts por agente por hora (30 por padrão, ajustável nas configurações dele).
- O Paperclip roda na mesma VM do escritório e aceita aprovações, comentários, issues, acordar, pausar, retomar e
  cancelar pela API com uma chave do conselho com permissão de escrita, guardada só na VM.
- No Paperclip, as ações aparecem como feitas pela chave do escritório; quem fez de verdade fica no registro do
  escritório.
- Liberar os scripts locais em cada agente do OpenBot é feito pelo dono, no OpenBot.

## Out of Scope

- Terminal, "assumir" sessão e encerrar processo: os agentes rodam dentro do Paperclip e do OpenBot.
- Criar ou apagar agentes, mudar instruções, permissões ou rotinas dos agentes.
- Entregas do Paperclip, cidade dos projetos e ditado.
- Anexos em mensagens (a interface do OpenBot não aceita).
