# Implementation Plan: Recentes, Agenda e Execução

**Branch**: `feat/equipe-recentes-agenda` | **Spec**: [spec.md](spec.md)

## Technical Context

Node + TypeScript sem dependência de runtime; vitest; página em TS puro. Tudo no modo equipe (`server/team/`), com a
chave do Paperclip da pessoa (`acl.keyFile`) e o filtro de contas da ACL, como em `server/team/inbox.ts`.

## Constitution Check

- Upstream primeiro: módulos novos (`server/team/agenda.ts`, `server/team/runlog.ts`, `client/src/ui/agenda.ts`,
  `client/src/ui/runlog.ts`); nos arquivos do upstream, só a troca dos botões no modo equipe.
- Repo público: sem nome, id ou endereço real em código, teste ou spec.
- Segurança: leitura com a chave da pessoa, filtro da ACL a cada pedido, ações com papel, origem, limite e registro.
- Privacidade: nada no snapshot nem na transmissão.

## Design

### Recentes (reuso das pendências)

- `TeamInbox` ganha a visão `recent`: `GET /api/team/inbox?view=recent` lista `GET /companies/:id/issues?status=done&
  sortField=updated&sortDir=desc&limit=50` por empresa liberada. Item `kind: 'done'`, `since` = conclusão.
- O cache fica por visão; detalhe, anexo e ação acham a referência nas duas visões (pendências primeiro).
- `load()` trata `done` como item em que se age: o comentário vale `reopens`; sem aprovar nem perguntas.
- Página: a classe `Inbox` recebe a visão; a de Recentes não tem selo e usa outro título e ícone.

### Agenda

- `GET /api/team/agenda`: `GET /companies/:id/routines` por empresa liberada; cada gatilho `schedule` ativo com
  `nextRunAt` vira uma linha (referência opaca, título, agente do escritório, próximo horário, cron, fuso, pausada,
  última execução). Em ordem de horário; pausadas no fim.
- `POST /api/team/agenda/:ref/run` → `POST /routines/:id/run` com `{ source: 'manual', idempotencyKey }`, para operador,
  com origem, limite e registro.
- Repetição em texto (`shared/cron-text.ts`): minuto e hora fixos, dia e mês `*`, dia da semana `*`, `1-5`, um dia ou
  lista. Fora disso, sem texto.
- Card do agente: a próxima rotina dele, da lista que a Agenda já leu.

### Execução

- `GET /api/team/agents/:id/run?offset=N`: agente visível pela ACL e do Paperclip (`target`); com a chave da pessoa,
  `GET /companies/:c/heartbeat-runs?agentId=:a&limit=1` e `GET /heartbeat-runs/:run/log?offset&limitBytes`.
- `shared/runlog.ts` transforma as linhas JSONL em eventos: texto (pedaços juntados), ferramenta (nome e estado, sem a
  saída), resultado e avisos; só linhas completas contam para o próximo `offset`. Na primeira leitura, só o final do
  registro.
- Página: janela própria que pede de 2 em 2 s enquanto aberta e rodando; até 400 eventos.

### Troca dos botões

- `access().inbox` (modo equipe com Paperclip) esconde "Meu dia" e timelapse e mostra Agenda e Recentes; os atalhos
  seguem. No card, "Abrir terminal" vira "Ver execução".

## Verificado no plano (2026-12-15, leitura na instância da equipe)

- `issues?status=done&sortField=updated&sortDir=desc` aceito; `sortField` só `updated|created|id`.
- `routines`: `triggers[].kind/cronExpression/nextRunAt/enabled`, `lastRun`, `assigneeAgentId`, `status`.
- `POST /routines/:id/run` aceita `source`, `idempotencyKey`, `triggerId`; exige gestão da rotina.
- `heartbeat-runs?agentId&limit` e `/heartbeat-runs/:id/log?offset&limitBytes` com `nextOffset`; eventos
  `acpx.text_delta`, `acpx.tool_call`, `acpx.result`, `acpx.status`, `acpx.session`.
