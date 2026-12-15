# Ensaio das ações

Pré-requisito: v1 no ar (specs/001-modo-central-equipe/quickstart.md). Definir `HABBLAUD_PAPERCLIP_ACTIONS=1` e
`HABBLAUD_TEAM_ORIGIN`. Cada pessoa que vai agir liga a própria conta do Paperclip, uma vez, no servidor:

```bash
npx tsx scripts/paperclip-link.ts <email-no-paperclip> <arquivo-da-chave>
```

A pessoa abre o endereço impresso, logada na conta dela, e aprova; o arquivo (modo 600, do usuário do serviço) vai em
`paperclipKey` na ACL. A chave de leitura continua sendo a de um usuário Viewer.

1. Usuário `viewer`: sem cartão, sem caixa, sem a seção "Trabalho".
2. Usuário `operator`: aprovação de rotina aparece; contratação não. Aprovar e conferir no Paperclip.
3. Mensagem a um agente em tarefa: um comentário na issue e uma execução só (não duas).
4. "Pedir trabalho": issue criada, atribuída, agente acorda.
5. `admin`: pausar, retomar, cancelar.
6. Conferir o `actions-*.jsonl`, o `SameSite` do cookie do Access e que o Paperclip mostra o nome de quem agiu.
