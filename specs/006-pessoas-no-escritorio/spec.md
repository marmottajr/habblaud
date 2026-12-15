# Spec 006: pessoas no escritório e tarefas entre pessoas

**Status**: aprovada pelo Igor em 2026-12-15 (presença + tarefa; sala do setor; conversa pela tarefa; todos para
todos).

## Problema

No modo equipe só os agentes do Paperclip aparecem e recebem tarefa pelo escritório. As pessoas da equipe não se veem
nem mandam tarefa umas às outras: hoje isso só dá pelo Paperclip, a que parte delas nem tem mais acesso.

## O que muda

1. **Boneco de cada pessoa.** Quem tem chave do Paperclip ligada na ACL (`paperclipKey`) aparece como personagem na sala
   do setor (campo opcional `"sector"` na regra do email; sem ele, a sala da empresa), com o nome da conta dela no
   Paperclip. Só aparece enquanto está com o escritório aberto (presença; some depois de 2 min sem a página). Com tarefa
   atribuída a ela no Paperclip (em andamento, senão a fazer, a mais recente), fica "trabalhando" e o balão mostra o
   título; sem tarefa, ociosa.
2. **Nova tarefa para pessoa.** O cartão da pessoa tem "Nova tarefa para Fulano": cria no Paperclip, com a chave de quem
   pede, uma tarefa atribuída a ela (`assigneeUserId`). Vale de todos para todos (papel `operator` ou `admin` na conta;
   a lista `"agents"` da 005 não limita pessoas). Sem mensagem direta, pausa ou cancelamento no cartão da pessoa.
3. **Tarefas entre pessoas nas Pendências.** As tarefas atribuídas à pessoa (a fazer, em andamento, bloqueadas) entram
   como "Tarefa para você", com comentário (a conversa) e "Concluir" (marca como feita). As que ela pediu a outra pessoa
   e ainda estão abertas entram como "Você pediu", com comentário: é ali que quem pediu acompanha a resposta.

## Fora do escopo

- Chat direto fora de tarefa.
- Habblaud World: desligado no modo equipe; nada de pessoas vai para lá.

## Permissão no Paperclip

Criar tarefa atribuída a uma pessoa exige a permissão `tasks:assign` sem escopo no Paperclip: o escopo
`tasks:assign_scope` por agente não cobre pessoas. Quem só tem o escopo por agente recebe "sua conta do Paperclip não tem
permissão para isto". O escritório continua limitando cada pessoa aos agentes da lista `"agents"`.

## Aceite

- Teste: pessoa online com tarefa aparece trabalhando na sala do setor; offline some; sem chave não aparece.
- Teste: "Nova tarefa" para pessoa cria issue com `assigneeUserId` e a chave de quem pediu; viewer recebe 403; mensagem,
  pausa e cancelamento numa pessoa são recusados.
- Teste: tarefa atribuída à pessoa aparece nas Pendências, aceita comentário e "Concluir".
- `npm run typecheck`, `npm run i18n:check`, vitest e build passando.
