# Research (lido no código do Paperclip instalado, 2026-12-14)

- `GET /api/companies/:companyId/attention?view=mine` devolve as pendências do usuário da chave; o total bate com
  `deskBadgeCount`. Sem `view`, vêm itens de outras pessoas. Tipos vistos: `review`, `issue_thread_interaction`,
  `blocker_attention`. A chave restrita a uma empresa pode ler.
- Item: `sourceKind`, `severity`, `whyNow`, `decisionVerbs`, `subject{id,identifier,title,status,href,metadata}`,
  `relatedIssue`, `audience`. `subject.href` é relativo.
- `GET /api/companies/:companyId/inbox/mine`: tarefas em que o usuário participou (candidata a "Minhas tarefas").
- Comentário de pessoa numa tarefa concluída, cancelada ou travada, com agente responsável, reabre a tarefa
  (`routes/issues.js`, `shouldImplicitlyMoveCommentedIssueToTodo`); em tarefa aberta, acorda o agente responsável
  (`services/issue-comment-wakeup.js`). Se o responsável é uma pessoa, ninguém é acordado.
- Em revisão com participante pendente, um comentário que pareça aprovação conclui a tarefa
  (`isApprovalReviewComment`).
- Perguntas: `POST /api/issues/:id/interactions/:interactionId/respond`.

## Verificado no plano

- Pergunta com `payload.supersedeOnUserComment` é cancelada por um comentário: nesses itens não há caixa de comentário.
- O update da tarefa aceita `status`, `assigneeAgentId`, `assigneeUserId` e `comment` juntos.
- Aprovar e pedir mudanças em revisão seguem a tabela do plan.md. Nenhuma escrita foi testada contra um Paperclip real:
  a primeira de cada ação deve ser conferida depois, só por leitura.
