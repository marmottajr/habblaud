# Feature Specification: Modo central da equipe (v1, só leitura)

**Feature Branch**: `feat/equipe-central`
**Created**: 2026-12-14
**Status**: Draft
**Input**: User description: "Um Habblaud numa VM central mostra os agentes do Paperclip e do OpenBot que rodam
nas VMs, acessado só pelo navegador, com identidade validada e cada usuário vendo só o que foi liberado para ele."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Ver o escritório dos agentes das VMs pelo navegador (Priority: P1)

O administrador abre o endereço do escritório no navegador, passa pelo login da empresa e vê, num escritório só,
os agentes do Paperclip (que rodam na própria VM central) e os do OpenBot (que rodam em outra VM), cada sessão como
um personagem na sala do seu projeto, em tempo quase real. Nada é instalado na máquina dele.

**Why this priority**: é o valor central do pedido: acompanhar os agentes de IA da empresa num lugar só.

**Independent Test**: com uma sessão do Paperclip e uma do OpenBot ativas, abrir o escritório pelo navegador como
administrador e ver os dois personagens trabalhando nas salas certas.

**Acceptance Scenarios**:

1. **Given** um agente do Paperclip trabalhando, **When** o administrador abre o escritório, **Then** ele vê o
   personagem na sala do projeto com a atividade atual.
2. **Given** um agente do OpenBot começa uma sessão na outra VM, **When** passam até 30 segundos, **Then** o
   personagem aparece no escritório central.
3. **Given** a sessão do agente termina, **When** o escritório atualiza, **Then** o personagem sai como no
   Habblaud original.

---

### User Story 2 - Cada usuário vê só o que foi liberado para ele (Priority: P1)

O operador comercial entra no mesmo endereço e vê só os agentes do Paperclip. As salas e os agentes do OpenBot não
aparecem para ele em nenhuma parte: escritório, lista lateral, linha do tempo, estatísticas e atualizações ao vivo.

**Why this priority**: sem isso o escritório não pode ser aberto para mais ninguém além do administrador.

**Independent Test**: configurar dois usuários com permissões diferentes, entrar com cada um e conferir, também
nas respostas do servidor, que um não recebe dado das contas do outro.

**Acceptance Scenarios**:

1. **Given** um usuário liberado só para as contas do Paperclip, **When** ele abre o escritório, **Then** nenhuma
   sala, agente, atividade, título, caminho ou número das contas do OpenBot chega ao navegador dele.
2. **Given** um usuário que passou pelo login da empresa mas não tem regra, **When** ele abre o escritório,
   **Then** vê uma mensagem de acesso não liberado e nenhum dado.
3. **Given** a regra de um usuário muda, **When** ele recarrega a página, **Then** passa a ver o que a regra nova
   libera, sem reiniciar o serviço.

---

### User Story 3 - Nenhuma ação sobre agentes a partir do escritório central (Priority: P2)

No escritório central não existe terminal, aprovação de permissões, envio de mensagens, início de agentes nem a
cidade online do Habblaud. Quem precisa agir sobre um agente faz isso pelo Paperclip ou pelo OpenBot.

**Why this priority**: reduz o risco da v1 a "quem vê o quê"; agir sobre agentes pela web é um shell remoto.

**Independent Test**: com qualquer usuário, tentar abrir o terminal, aprovar uma permissão, mandar mensagem ou
iniciar um agente, pela interface e por chamada direta ao servidor; tudo é recusado.

**Acceptance Scenarios**:

1. **Given** o modo central ligado, **When** qualquer usuário tenta usar terminal, aprovação, mensagem ou início
   de agente, **Then** o servidor recusa e a interface não mostra esses controles.
2. **Given** o modo central ligado, **When** o serviço sobe, **Then** nada é enviado à cidade online do Habblaud.

---

### Edge Cases

- Requisição sem a credencial do login da empresa, com credencial vencida, com assinatura inválida ou emitida
  para outra aplicação: recusada, sem nenhum dado.
- Chaves públicas do login da empresa indisponíveis no momento: acesso negado até conseguir validar (falha fecha).
- Arquivo de permissões ausente, ilegível ou inválido: ninguém vê nada, e o problema aparece no log.
- A sincronização da outra VM para por horas: os agentes do OpenBot somem por inatividade como no original; os do
  Paperclip continuam.
- Atualização ao vivo já aberta quando a permissão de um usuário é retirada: ele deixa de receber eventos das
  contas retiradas no máximo ao reconectar.
- Serviço sem as variáveis do modo central: comportamento idêntico ao Habblaud original.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: O sistema MUST mostrar, num escritório só, os agentes do Paperclip, obtidos da API do próprio
  Paperclip (os agentes dele não gravam sessões do Claude Code em disco: cada execução vai para o log interno do
  Paperclip), e as sessões do OpenBot, lidas das cópias sincronizadas das pastas de sessão (Claude Code e Codex).
- **FR-001a**: Cada agente MUST aparecer com o nome e o cargo reais da sua origem: no Paperclip, o nome e o cargo
  cadastrados nele; no OpenBot, o nome do agente, ligado à pasta de trabalho dele (uma pasta por agente). Nome
  sorteado só para quem não tiver nome conhecido (por exemplo, subagentes).
- **FR-001b**: Os agentes do Paperclip MUST ficar numa sala por empresa (ou projeto) do Paperclip, trabalhando
  quando há execução em andamento e com a tarefa (issue) atual como atividade; os do OpenBot, numa sala com o nome
  do agente ou da equipe, nunca com o identificador técnico da pasta.
- **FR-002**: Cada origem de sessões MUST aparecer como uma conta própria e identificável (por exemplo
  "Paperclip", "OpenBot Claude", "OpenBot Codex").
- **FR-003**: O sistema MUST validar a credencial do login da empresa (assinatura, aplicação de destino, emissor e
  validade) em toda requisição antes de servir qualquer dado, inclusive página, atualizações ao vivo e arquivos
  estáticos que revelem dados.
- **FR-004**: O sistema MUST identificar o usuário pelo email contido na credencial validada; nenhum outro
  cabeçalho da requisição serve como identidade.
- **FR-005**: O sistema MUST ler as permissões de um arquivo fora do repositório que liga cada email às contas
  que ele vê, com a opção "todas".
- **FR-006**: O sistema MUST filtrar no servidor, antes de enviar, tudo o que pertence a contas não liberadas:
  salas, agentes, atividades, detalhes do agente, uso das contas e atualizações ao vivo. Na v1, estatísticas do dia
  e linha do tempo gravada ficam indisponíveis no modo central (misturam todas as contas).
- **FR-007**: Email sem regra, arquivo de permissões ausente ou inválido MUST resultar em nenhum dado.
- **FR-008**: Mudanças no arquivo de permissões MUST valer no próximo carregamento da página, sem reiniciar.
- **FR-009**: No modo central, terminal, aprovação de permissões, envio de mensagens, início de agentes e a cidade
  online MUST ficar desligados no servidor e ausentes da interface.
- **FR-010**: Sem as variáveis do modo central, o sistema MUST se comportar como o Habblaud original.
- **FR-011**: Acessos recusados MUST ser registrados em log com motivo e email (quando houver), sem registrar a
  credencial.
- **FR-012**: O repositório MUST NOT conter emails, endereços internos, chaves ou nomes de pessoas; exemplos usam
  valores fictícios.

### Key Entities

- **Usuário**: pessoa identificada pelo email vindo do login da empresa.
- **Regra de acesso**: email e a lista de contas que ele vê (ou "todas").
- **Conta**: uma origem de sessões (uma pasta de sessões de um usuário de sistema numa VM), com nome exibido.
- **Sessão / agente**: personagem no escritório, sempre pertencente a uma conta, com nome e cargo.
- **Cadastro de nomes do OpenBot**: liga a pasta de trabalho de cada agente ao nome e ao cargo dele; fica fora do
  repositório.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Um agente novo nas VMs aparece no escritório em até 30 segundos.
- **SC-002**: Em teste com dois usuários de permissões diferentes, 0 itens de contas não liberadas chegam ao
  navegador do usuário restrito, conferido nas respostas do servidor e nas atualizações ao vivo.
- **SC-003**: 100% das requisições sem credencial válida são recusadas sem dado.
- **SC-004**: 100% das tentativas de terminal, aprovação, mensagem e início de agente no modo central são recusadas.
- **SC-005**: Com o modo central desligado, a suíte de testes do Habblaud original passa sem alteração.
- **SC-007**: 100% dos agentes principais do Paperclip e do OpenBot aparecem com o nome e o cargo reais.
- **SC-006**: Nenhuma instalação nas máquinas dos usuários: acesso só pelo navegador.

## Assumptions

- O escritório central fica atrás do login da empresa (Cloudflare Access), que já autentica as pessoas; o
  Habblaud só valida a credencial e aplica as permissões.
- O Habblaud roda na VM que hospeda o Paperclip e lê o Paperclip pela API dele, com uma chave só de leitura
  (verificado em 2026-12-14: as execuções dos agentes ficam no log interno do Paperclip, não em sessões do Claude
  Code).
- As sessões do OpenBot chegam por sincronização de pastas de uma VM para a outra, só de ida, só as pastas de
  sessão (sem configurações nem credenciais). O volume medido em 2026-12-14 é pequeno (dezenas de MB).
- Usuários previstos: um administrador (vê tudo) e um operador comercial (vê só o Paperclip). Poucos usuários;
  não há tela de gestão de permissões na v1, a regra é editada no arquivo.
- Agentes que rodam nas máquinas pessoais dos usuários ficam fora da v1.
- Fora do escopo: agente próprio de envio, ações sobre agentes, eventos externos vindos de outras máquinas.
