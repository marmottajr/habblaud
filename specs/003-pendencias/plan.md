# Plano: Minhas pendências (003)

Node/TS, sem dependência nova. Constituição: sem segredo nem endereço no repo; textos por `tr()`; só modo equipe.

## Servidor

- `server/sources/paperclip/inbox.ts`: cliente por pessoa (GET/POST/PATCH com a chave dela); só caminhos fixos.
- `server/team/inbox.ts`: rotas atrás do mesmo JWT, fora do snapshot e do SSE.
  - `GET /api/team/inbox`: `{linked, items, at}`. `attention?view=mine` de cada empresa que a ACL libera à pessoa,
    filtrado de novo no servidor: item cujo `audience.userId` não é o dela sai. Aprovações (`approval`) ficam fora (já
    aparecem no agente). Cache de 15 s por pessoa.
  - `GET /api/team/inbox/:ref`: descrição, comentários, o que dá para fazer e `rev`.
  - `POST /api/team/inbox/:ref/{approve|changes|comment|answer}`: `{rev, text?, answers?}`.
- `ref` é opaco (hash); o servidor relê a lista da pessoa (sem cache ao agir) e resolve o item por ela. `rev` = hash do
  estado da tarefa (status, responsáveis, `updatedAt`, último comentário, pergunta pendente): mudou, 409.
- Ações com as regras da v2: `Origin` + JSON, papel `operator` ou `admin` na conta, limite, trava por item (vale entre pessoas; o servidor é um processo só),
  registro sem o texto (tentativa antes de chamar o Paperclip), marca "via escritório" nos textos.
- Textos vindos do Paperclip passam por `maskSecrets` e têm tamanho máximo.
- Link: `HABBLAUD_PAPERCLIP_PUBLIC_URL` (opcional) + `href` relativo; o resultado tem de ficar na mesma origem; `href` com `\\`, controle ou sem uma só `/` no começo é descartado.
- Descrição e comentários vão à página como texto (`textContent`), nunca como HTML.

## O que cada ação faz no Paperclip

| Ação | Quando | Chamada |
|---|---|---|
| aprovar | item em revisão com tarefa `in_review` | `PATCH /issues/:id {status:"done"}` |
| pedir mudanças | idem, com texto | sem política de execução: `PATCH {status:"todo", assigneeAgentId, assigneeUserId:null, comment}`; com política: `PATCH {status:"in_progress", comment}` (o Paperclip devolve a quem executou) |
| comentar | qualquer item com tarefa | `POST /issues/:id/comments {body, clientRequestId}` |
| responder | pergunta pendente | `POST /issues/:id/interactions/:iid/respond {answers}` |

- Para quem volta: o agente do último comentário de agente; na falta, o agente que criou a tarefa. Sem agente, "pedir
  mudanças" não é oferecido. A página mostra o nome antes do envio.
- Aviso antes de comentar: tarefa concluída ou travada com agente reabre; em revisão com a própria pessoa como
  responsável, o comentário não devolve a tarefa. Com revisão por política pendente (`executionState.status ===
  'pending'`) um comentário pode concluir a tarefa, então não há caixa de comentário: só Aprovar e Pedir mudanças.
- `blocker_attention`, `recovery_action` e tipos desconhecidos: só leitura e link.

## Página

- Botão na barra superior com o total (só quando `/api/access` diz `inbox: true`), atualizado a cada 60 s com a aba
  visível. Janela com a lista e, ao abrir um item, a conversa e as ações. Componente carregado sob demanda.

## Testes

Unidade no servidor: recorte por pessoa (duas pessoas, contas diferentes), sem chave, `rev` velho, papel `viewer`,
cada chamada da tabela, texto que vira aprovação, `href` inválido. Página: modelo (rótulos e o que aparece) em teste
puro.

## Anexos

- Lista: `GET /issues/:id/attachments` mais os ids de links `/api/attachments/<uuid>/content` da descrição e dos
  comentários.
- Download: `GET /api/team/inbox/:ref/files/:uuid`. O uuid precisa estar na lista do item; o servidor baixa com a chave
  da pessoa (até 25 MB) e responde com `nosniff`. Só png, jpeg, gif, webp, pdf, mp4, webm, mpeg/mp4/ogg/wav de áudio são
  `inline`; o resto é `attachment` com `application/octet-stream`. Fora PDF, também vai `Content-Security-Policy:
  sandbox; default-src 'none'`.
- Envio: os arquivos vão em base64 no mesmo pedido de `comment` ou `changes` (`files: [{name, type, data}]`), para
  conferir o `rev` antes de tocar no Paperclip. O servidor envia cada um em
  `POST /companies/:companyId/issues/:issueId/attachments` (campo `file`) e põe os ids em `attachmentIds`. Os ids
  enviados ficam em memória por rascunho e conteúdo, para o reenvio não duplicar.
