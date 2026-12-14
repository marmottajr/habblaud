# Data model: ações pelo escritório da equipe

## Permissões (arquivo de ACL)

`users.<email>.paperclipKey` (opcional): caminho absoluto do arquivo com a chave do Paperclip da pessoa; sem ele, só vê.
`users.<email>.accounts`: `"*"` ou lista (v1, só leitura), ou objeto conta -> `viewer` | `operator` | `admin`, com
`"*"` valendo para as contas não listadas. Valor inválido invalida o arquivo inteiro.

## Snapshot (só para quem tem papel na conta)

- `AgentInfo.team`: `{ role, paused, running, task?, run? }` (`task` e `run` são referências opacas).
- `AgentInfo.canMessage`: há tarefa em andamento e o agente não está pausado.
- `AgentInfo.permission`: aprovação pendente mais antiga do agente, só se o papel decide aquele tipo; `queued` conta
  as demais. `tool` = `paperclip:<tipo>`.

## Registro de ações

`<dataDir>/team/actions-AAAA-MM.jsonl`, modo 600, uma linha por tentativa:
`{at, id, email, role, kind, agentId, account, target, code, choice, result, status}`. Sem texto digitado. A linha
`result: "attempt"` é gravada antes de chamar o Paperclip; se não der para gravar, a ação é recusada (503). Pedidos barrados pelo
limite por usuário não entram.
