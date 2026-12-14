# Feature Specification: Minhas pendências no escritório

**Feature Branch**: `feat/equipe-pendencias`

**Created**: 2026-12-14

**Status**: Draft

**Input**: "deveria ter as tarefas aguardando alguma ação do usuário que está autenticado"

## Contexto

Hoje o escritório mostra os agentes e as aprovações deles, mas não o que está esperando a pessoa: tarefas em revisão,
perguntas feitas pelos agentes e tarefas travadas que pedem um humano. A pessoa descobre isso no Paperclip. O Paperclip
já calcula essa lista por usuário (o mesmo número que ele mostra no seu selo de pendências).

## User Scenarios & Testing

### User Story 1 - Ver o que está esperando por mim (Priority: P1)

A pessoa abre o escritório e vê quantas coisas esperam por ela e a lista delas: título, tipo, motivo e desde quando.
Abre um item, lê a conversa da tarefa e a resposta do agente, e pode abrir a tarefa no Paperclip.

**Why this priority**: é o pedido; só ler já evita ir ao Paperclip para saber se há algo pendente.

**Independent Test**: com uma tarefa em revisão atribuída à pessoa, o escritório mostra o item e a conversa, e o total é
o mesmo do selo do Paperclip.

**Acceptance Scenarios**:

1. **Given** uma pessoa com a conta do Paperclip ligada, **When** abre o escritório, **Then** vê só as pendências dela,
   das empresas que o escritório libera para ela.
2. **Given** um item da lista, **When** o abre, **Then** lê a descrição e os comentários da tarefa, com autor e hora.
3. **Given** uma pessoa sem conta ligada, **When** abre o escritório, **Then** vê o aviso de como ligar, sem lista e sem
   erro.
4. **Given** duas pessoas diferentes, **When** cada uma abre o escritório, **Then** nenhuma vê item ou contagem da outra.

### User Story 2 - Resolver sem sair do escritório (Priority: P2)

Num item em revisão a pessoa aprova ou pede mudanças (com o motivo); em qualquer item com tarefa, responde com um
comentário. O escritório diz o que vai acontecer antes do envio (se o agente volta a trabalhar).

**Why this priority**: fecha o ciclo; sem isso a lista só avisa.

**Independent Test**: pedir mudanças num item em revisão e ver, no Paperclip, a tarefa de volta com o agente, em nome da
pessoa.

**Acceptance Scenarios**:

1. **Given** um item em revisão, **When** a pessoa aprova, **Then** a tarefa fica concluída no Paperclip em nome dela e
   sai da lista.
2. **Given** um item em revisão, **When** pede mudanças com um texto, **Then** a tarefa volta para o agente com o texto.
3. **Given** um comentário que não muda quem age, **When** a pessoa vai enviar, **Then** o escritório avisa que o item
   continua pendente.
4. **Given** o item mudou depois de aberto, **When** a pessoa age, **Then** o escritório recusa e mostra o estado atual.

### User Story 3 - Responder as perguntas dos agentes (Priority: P3)

Quando o agente fez uma pergunta com opções na tarefa, a pessoa escolhe e envia pelo escritório.

**Why this priority**: são poucos itens, e o link para o Paperclip cobre até lá.

**Independent Test**: responder uma pergunta pendente e ver o agente continuar.

**Acceptance Scenarios**:

1. **Given** uma pergunta pendente, **When** a pessoa responde, **Then** o Paperclip registra a resposta em nome dela e o
   agente continua.

### Edge Cases

- O Paperclip fora do ar: a lista mostra o erro e a última hora de atualização; o resto do escritório segue.
- A chave da pessoa vencida ou revogada: aviso para ligar de novo.
- Itens travados ou de recuperação: só leitura e link para o Paperclip.
- Aprovações continuam como na v2 (junto do agente); não aparecem duas vezes.
- Texto de tarefa com conteúdo sensível: aparece mascarado, como no resto do escritório.

## Requirements

- **FR-001**: O escritório MUST listar as pendências da própria pessoa, pela mesma definição do Paperclip, com o total.
- **FR-002**: A lista MUST ser lida com a chave da própria pessoa, nunca com a chave compartilhada de leitura.
- **FR-003**: A lista e as conversas MUST ser entregues só à pessoa dona, nunca na transmissão compartilhada do
  escritório, e só das contas que a ACL libera para ela.
- **FR-004**: A pessoa MUST poder abrir a conversa de um item e o link da tarefa no Paperclip.
- **FR-005**: Aprovar, pedir mudanças e comentar MUST sair em nome da pessoa e seguir as regras das ações da v2
  (origem, papel na conta, registro sem o texto, efeito uma vez só, alvo resolvido no servidor).
- **FR-006**: Antes de um comentário que possa aprovar ou reabrir a tarefa, o escritório MUST dizer isso.
- **FR-007**: A lista MUST se atualizar sozinha em até 1 minuto e logo depois de uma ação da pessoa.

## Success Criteria

- **SC-001**: O total no escritório é igual ao selo de pendências do Paperclip da mesma pessoa.
- **SC-002**: Ler o pedido e a resposta do agente de um item leva no máximo dois cliques.
- **SC-003**: Nenhuma pessoa vê item, contagem ou texto de outra.

## Assumptions

- Vale para agentes do Paperclip; o OpenBot segue só visível.
- Cada pessoa já ligou a própria conta (v2).

## Fora de escopo (decisão pendente)

- Tarefas já concluídas (o resultado de um pedido que terminou sem pedir nada) não são pendência e ficam fora desta
  versão. Candidata a uma seção "Minhas tarefas", com o que a pessoa criou ou comentou.
- Criar ou reatribuir tarefas e documentos (anexos entraram depois: ver o acréscimo no fim).

## Acréscimo: anexos (2026-12-14)

**História 4 (P2)**: ao abrir um item, a pessoa vê os arquivos da tarefa (os anexados a ela e os citados na conversa) e
pode abrir ou baixar cada um. Ao comentar ou pedir mudanças, pode anexar arquivos.

- FR-008: só se baixa arquivo que aparece no item da própria pessoa, sempre com a chave dela.
- FR-009: arquivo vindo do Paperclip nunca é executado como página do escritório: fora imagem, PDF, áudio e vídeo,
  é sempre baixado.
- FR-010: até 5 arquivos por envio, 10 MB cada, 20 MB no total; o limite de tipos é o do Paperclip.
- FR-011: reenviar o mesmo rascunho não duplica comentário nem arquivo.
- Anexar não se aplica a aprovar nem a responder perguntas.
