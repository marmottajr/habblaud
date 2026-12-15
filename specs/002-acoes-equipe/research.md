# Research: Ações no Paperclip pelo escritório da equipe (v2)

Fonte das rotas: o servidor do Paperclip instalado (`@paperclipai/server`, `dist/routes/*.js`) e os schemas
(`@paperclipai/shared`, `dist/**/*.js`), versão `paperclipai@2026.1207.0`, lidos em 2026-12-14.

## R1. Rotas do Paperclip usadas

| Ação | Rota | Corpo | Observação |
|---|---|---|---|
| Listar aprovações pendentes | `GET /api/companies/:companyId/approvals?status=pending` | | leitura, já no modelo da v1 |
| Aprovar | `POST /api/approvals/:id/approve` | `{ decisionNote? }` | `assertBoard`; devolve a aprovação (com `status`) |
| Rejeitar | `POST /api/approvals/:id/reject` | `{ decisionNote? }` | `assertBoard` |
| Pedir revisão | `POST /api/approvals/:id/request-revision` | `{ decisionNote? }` | `assertBoard` |
| Comentar na aprovação | `POST /api/approvals/:id/comments` | `{ body }` | |
| Comentar na issue | `POST /api/issues/:id/comments` | `{ body, clientRequestId (uuid), resume? }` | `clientRequestId` = idempotência |
| Criar issue | `POST /api/companies/:companyId/issues` | `{ title, description, assigneeAgentId, ... }` | sem chave de idempotência [a validar] |
| Acordar agente | `POST /api/agents/:id/wakeup` | `{ source: 'on_demand', reason, idempotencyKey }` | `idempotencyKey` = idempotência |
| Pausar / retomar | `POST /api/agents/:id/pause`, `/resume` | | `assertBoard` |
| Cancelar execução | `POST /api/heartbeat-runs/:runId/cancel` | `{ cancellationRequestId? }` | `assertBoard`, "Cancelled by a board operator" |

Decisão: usar só essas rotas, todas de conselho (board). Nada de rotas de agente (`req.actor.type === 'agent'`).

## R2. Chave do Paperclip com escrita

A v1 lê com uma chave de conselho (`Authorization: Bearer`, `findBoardApiKeyByToken`). As chaves de conselho têm
`companyId` e `scopes` (`scopes.actions`, casados por padrão em `actionMatchesScopePattern`, com ações como
`approvals.decide`, `agents.lifecycle.manage`). A rota pública de criar chave (`createBoardApiKeySchema`) só aceita
`name`, `expiresAt` e `requestedCompanyId`.

Decisão: duas chaves separadas no servidor central, em arquivos separados:
- leitura (a da v1);
- ações, restrita às ações listadas em R1 se o Paperclip deixar criar chave com `scopes.actions`
  [a validar: caminho para criar chave com escopo, pelo fluxo de login da CLI (`clientScopesSchema`)]; senão, uma
  chave de conselho comum, registrada como risco.

O escritório só chama as rotas de R1 com a chave de ações, por uma lista fixa (sem proxy genérico).

## R3. Papéis no arquivo de permissões (por conta)

Cada empresa do Paperclip é uma conta (`paperclip-<prefixo>`, v1). Como vai haver mais de uma empresa, o papel é
por conta. Formato da v1: `{"users":{"email":{"accounts":"*"|[ids]}}}`, que continua valendo e dá só leitura.
Decisão: `accounts` também aceita um objeto conta -> papel, e `"*"` como chave vale para as contas não listadas:

```json
{"users": {
  "admin@example.com":  {"accounts": {"*": "admin"}},
  "ops@example.com":    {"accounts": {"paperclip-exp": "operator", "paperclip-vnd": "viewer"}},
  "leitor@example.com": {"accounts": ["paperclip-exp"]}
}}
```

Papéis: `viewer` (padrão), `operator`, `admin`. Toda ação confere o papel na conta do agente alvo (R9).

Alternativa rejeitada: um papel por usuário para todas as contas: com várias empresas, alguém que opera uma teria
o mesmo poder nas outras.

## R4. Proteção contra requisição forjada

O Access autentica pelo cookie `CF_Authorization`, que o navegador manda sozinho. Decisão, para toda rota de ação:
- `Content-Type: application/json` (form HTML não manda JSON sem preflight);
- `Origin` presente e igual ao endereço público configurado (`HABBLAUD_TEAM_ORIGIN`);
- `Sec-Fetch-Site: same-origin` quando presente.
O cliente do upstream já manda JSON em todo POST.

## R5. Reaproveitar a interface do Habblaud

O cliente já tem:
- cartão "precisa de você" a partir de `AgentInfo.permission` (`PermissionRequestInfo`), com detalhe por
  `GET /api/permissions/:id` e decisão por `POST /api/permissions/:id/decision` (`{behavior: 'allow'|'deny', message?}`);
- caixa de mensagem a partir de `AgentInfo.canMessage`, com `POST /api/messages` (`{agentId, text}` → `201 OutboxMessage`).

Decisão: o modo equipe implementa essas mesmas rotas para agentes do Paperclip:
- aprovação pendente vira `permission` do agente que pediu (`provider: 'external'`, `tool: 'paperclip:<tipo>'`);
- `allow` = aprovar, `deny` = rejeitar, `message` = `decisionNote`;
- "pedir revisão" precisa de um terceiro botão: mudança pequena no cartão, só quando o pedido trouxer
  `actions: ['approve','reject','revise']` (campo novo opcional em `PermissionRequestInfo`);
- mensagem = comentário na issue em andamento (`clientRequestId` = id da mensagem) + wakeup (`idempotencyKey` = id).

"Novo agente" do upstream escolhe pasta, não agente: o pedido de trabalho novo usa uma caixa nova no detalhe do
agente (título + descrição), sem mexer no fluxo de pasta.

Pausar, retomar e cancelar: botões novos no detalhe do agente, só para `admin`.

## R6. Registro de ações

Arquivo JSONL em `<dataDir>/team/actions-YYYY-MM.jsonl` (permissão 600), uma linha por ação:
`{at, email, role, agentId, kind, target, result, httpStatus}`. Sem texto de mensagem, comentário ou nota.
Rotação mensal pelo nome do arquivo; sem limpeza automática na v2.

## R7. "Meu dia", Timelapse e notificações por usuário (P2)

- "Meu dia" (`DayStatsService`) amostra o escritório inteiro. Decisão: uma amostra por conta e a soma das contas do
  usuário na leitura [a validar: se as métricas do dia são somáveis entre contas].
- Timelapse (`timeline`): grava snapshots inteiros; o recorte por usuário passa pelo mesmo `filterSnapshot` na
  leitura.
- Push: a assinatura passa a guardar o email do Access de quem assinou; cada aviso vai só a quem tem a conta.

Por ser maior e independente das ações, US4 é a última fase e pode virar uma entrega separada.

## R8. Idempotência (conferida no código do Paperclip instalado)

- Comentar numa issue atribuída e criar uma issue atribuída **já acordam o responsável**: o escritório não chama
  `wakeup`. A mensagem só é aceita quando o agente é o responsável atual da issue em execução (lida na hora).
- `clientRequestId` é guardado para sempre; repetir com texto diferente dá conflito. A página cria um `ref` por
  rascunho e o mantém até o envio dar certo; chave = hash de (email, agente, issue, ref, texto), e o código escrito no
  comentário sai dela. O rascunho também leva a referência opaca da tarefa mostrada; cancelar leva a da execução.
- Antes de comentar, a execução em andamento é relida: tarefa diferente da que a página mostrava = recusa.
- Issue nova não tem chave: trava + recusa de repetição (mesmo agente e título) por 5 min, marcada antes da chamada.
- Trava em memória por (usuário, agente, tipo) enquanto a ação está em andamento.
- Aprovação: o escritório só decide o que a última leitura deu como pendente; decisão repetida ou conflitante é
  resolvida pelo Paperclip.

## R9. Alvos resolvidos no servidor

A página manda só ids que estão no recorte do usuário: o id do pedido (`permission.id`), o `AgentInfo.id` e, para
cancelar, nada além do agente (a execução atual vem da última leitura de `live-runs`). O servidor resolve empresa,
aprovação, issue e execução a partir do estado da fonte do Paperclip, nunca de `companyId` ou `issueId` da página.

## R10. Política por tipo de aprovação

`operator` decide os tipos de rotina (lista fechada, ex.: estratégia, revisão de tarefa); tipos de alto impacto
(contratar ou desligar agente, orçamento) e tipos desconhecidos exigem `admin` na versão instalada: `hire_agent`, `approve_ceo_strategy`,
`budget_override_required`, `request_board_approval`.

## Limites conhecidos

- Aprovação sem agente solicitante (ex.: estouro de orçamento aberto pelo sistema) não aparece: não há personagem
  para o cartão. Responde-se no Paperclip.
- O comentário da decisão vai em rejeitar e pedir revisão; aprovar é um clique, sem comentário.

**Restrição da chave de cada pessoa (2026-12-14)**: quem restringe é `companyId` no corpo de `POST /board-api-keys`
(`requestedCompanyId` sozinho não restringe); a chave restrita recebe 403 em `GET /board-api-keys`, o que o
`scripts/paperclip-link.ts` usa como conferência.
