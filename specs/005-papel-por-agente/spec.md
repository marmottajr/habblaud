# Spec 005: papel por agente no modo equipe

**Status**: aprovada pelo Igor em 2026-12-15 ("sim").

## Problema

No modo equipe o papel (viewer, operator, admin) vale para a conta inteira. Quem opera a conta age sobre todos os
agentes dela: manda mensagem, aprova, comenta, roda rotina e cria tarefa para qualquer um. A equipe quer que cada
pessoa veja todos os agentes, mas só aja sobre os do próprio setor.

## O que muda

- A regra de cada email na ACL ganha o campo opcional `"agents"`: lista de nomes de agentes (sem diferença de caixa).
- Com a lista, o papel da conta só vale para esses agentes. Para os outros, e para nome de agente desconhecido, a
  pessoa é `viewer`: vê, mas não age. Pendência atribuída à própria pessoa é dela (decisão do Igor, 2026-12-15): o agente que fez o trabalho
  não conta, só o responsável agente (que o comentário acorda) e, em "pedir mudanças", quem recebe de volta. Sem
  nenhum desses, vale o papel da conta; atribuída a outra pessoa, conta também o agente do item; rotina sem agente continua só leitura.
- Recentes e Agenda (decisão do Igor, 2026-12-19): com a lista, mostram só tarefas concluídas e rotinas dos agentes
  dela; rotina sem agente sai, tarefa concluída atribuída à pessoa ou criada por ela fica.
- Sem a lista, nada muda (o papel vale para a conta inteira, como antes).
- Lista vazia, com item que não é texto ou com texto vazio: ACL inválida (falha fecha, como o resto do arquivo).

Exemplo: `{"users": {"suporte@example.com": {"accounts": {"paperclip-x": "operator"}, "agents": ["Otto", "Lia"]}}}`.

## Onde vale (servidor, não só tela)

Todo ponto que hoje pergunta o papel passa o nome do agente: cartão do agente (mensagem, aprovação, pausa), ações
(`/api/team/actions`), detalhe e ações das pendências, Agenda (`canRun`) e "Rodar agora". Nas pendências, o papel vale para todos os agentes que a ação mexe (o do
item, o responsável atual e quem recebe de volta). A tela já esconde os botões quando o servidor devolve `viewer`, e o
cartão de um agente do Paperclip sem papel mostra "Só leitura" no lugar da caixa de mensagem.

## Fora do escopo

- Nomes com mais de 40 caracteres: o escritório guarda o nome do agente cortado em 40, e a lista compara com ele.

- O Paperclip continua aceitando, pela interface dele, comentários do operador em qualquer tarefa visível. O corte
  de criar tarefa fica nas permissões do Paperclip (`tasks:assign_scope`).
- Lista por setor (`sectors.json`): o nome do agente basta e não depende de outro arquivo.

## Aceite

- Teste: operador com `agents` age no agente da lista e recebe 403 / `viewer` nos outros (ações, pendências, agenda,
  rodar agora, cartão).
- Teste: ACL com `agents` inválido não carrega.
- `npm run typecheck`, `npm run i18n:check`, vitest e build passando.
