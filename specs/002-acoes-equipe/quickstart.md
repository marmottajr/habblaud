# Ensaio das ações

Pré-requisito: v1 no ar (specs/001-modo-central-equipe/quickstart.md). Criar a chave de ações no Paperclip pede
aprovação do responsável; gravar em `HABBLAUD_PAPERCLIP_ACTIONS_TOKEN_FILE` (modo 600) e definir
`HABBLAUD_TEAM_ORIGIN`.

1. Usuário `viewer`: sem cartão, sem caixa, sem a seção "Trabalho".
2. Usuário `operator`: aprovação de rotina aparece; contratação não. Aprovar e conferir no Paperclip.
3. Mensagem a um agente em tarefa: um comentário na issue e uma execução só (não duas).
4. "Pedir trabalho": issue criada, atribuída, agente acorda.
5. `admin`: pausar, retomar, cancelar.
6. Conferir o `actions-*.jsonl`, o `SameSite` do cookie do Access e que a chave de ações, se tiver escopo, é recusada
   fora das rotas usadas.
