# Rotas de ação (porta do modo equipe)

Só existem com `HABBLAUD_PAPERCLIP_ACTIONS=1` e `HABBLAUD_TEAM_ORIGIN`; a ação usa a chave do Paperclip da própria
pessoa (403 se ela não ligou a conta, ou se o Paperclip a recusar). Toda uma exige o JWT do Access,
`Content-Type: application/json`, `Origin` igual ao do escritório e papel na conta do agente.

| Rota (POST) | Corpo | Papel |
|---|---|---|
| `/api/permissions/:id/decision` | `{behavior: allow\|deny\|revise, message?}` | operator (rotina), admin (demais tipos) |
| `/api/messages` | `{agentId, text, ref, task}` (`task` = `team.task` do snapshot) | operator |
| `/api/team/agents/:id/issues` | `{title, description?}` | operator |
| `/api/team/agents/:id/pause`, `resume` | `{}` | admin |
| `/api/team/agents/:id/cancel` | `{run}` (= `team.run`) | admin |

Respostas: `200`/`201` feito; `400` corpo inválido; `403` origem ou papel; `404` fora do recorte ou pedido já
respondido; `409` estado não permite ou ação em andamento (`code: "task-changed"` na mensagem para tarefa que já mudou); `429` limite; `502` o Paperclip recusou ou não respondeu.
