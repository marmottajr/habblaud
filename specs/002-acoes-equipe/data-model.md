# Data model: ações pelo escritório da equipe

## Permissões (arquivo de ACL)

`users.<email>.accounts`: `"*"` ou lista (v1, só leitura), ou objeto conta -> `viewer` | `operator` | `admin`, com
`"*"` valendo para as contas não listadas. Valor inválido invalida o arquivo inteiro.

## Snapshot (só para quem tem papel na conta)

- `AgentInfo.team`: `{ role, paused, running }`.
- `AgentInfo.canMessage`: há tarefa em andamento e o agente não está pausado.
- `AgentInfo.permission`: aprovação pendente mais antiga do agente, só se o papel decide aquele tipo; `queued` conta
  as demais. `tool` = `paperclip:<tipo>`.

## Registro de ações

`<dataDir>/team/actions-AAAA-MM.jsonl`, modo 600, uma linha por tentativa:
`{at, id, email, role, kind, agentId, account, target, result, status}`. Sem texto digitado. Pedidos barrados pelo
limite por usuário não entram.
