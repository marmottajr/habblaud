# Implementation Plan: Ações no Paperclip pelo escritório da equipe (v2)

**Branch**: `feat/equipe-acoes` | **Date**: 2026-12-14 | **Spec**: [spec.md](spec.md)

## Summary

O modo equipe ganha ações sobre os agentes do Paperclip: responder aprovações, mandar mensagem (comentário +
acordar), pedir trabalho (issue nova), pausar, retomar e cancelar. Cada ação vira uma chamada fixa à API do
Paperclip (R1), com papel por usuário (R3), proteção contra requisição forjada (R4) e registro (R6). A interface
reaproveita o cartão "precisa de você" e a caixa de mensagem do upstream (R5).

## Technical Context

**Language/Version**: TypeScript, Node 22 (como o upstream)
**Primary Dependencies**: nenhuma nova (constituição III)
**Storage**: arquivos no `dataDir` (registro de ações)
**Testing**: vitest, API do Paperclip simulada
**Target Platform**: VM Linux central (a do Paperclip)
**Constraints**: falha fecha; nenhuma rota de ação fora da lista; OpenBot sem ações

## Constitution Check (2.0.0)

| Princípio | Como o plano cumpre |
|---|---|
| I. Upstream primeiro | código novo em `server/team/` e `server/sources/paperclip/`; toques no upstream: `PermissionRequestInfo.actions` e o cartão (botão "pedir revisão"), detalhe do agente (trabalho novo, controle) |
| II. Repo público | chaves e endereço público por variável; nada interno |
| III. Zero dependência | `fetch` e `node:crypto` |
| IV. Seguro por padrão | ações só pela API do Paperclip, papel, Origin, limite e registro; terminal continua fora |
| V. Cada um vê o seu | ações checam a conta do agente na ACL do usuário, além do papel |
| VII. Simplicidade | papel por conta no mesmo arquivo da v1; rotas do upstream reaproveitadas |

## Project Structure

```text
server/team/
├── acl.ts            # + papel por conta (R3)
├── actions.ts        # novo: rotas de ação (papel, Origin, limite, registro) -> PaperclipActions
├── audit.ts          # novo: registro JSONL (R6)
├── http.ts           # + POST das rotas de ação; GET /api/permissions/:id
└── filter.ts         # + permission e canMessage para quem pode agir
server/sources/paperclip/
├── source.ts         # + aprovações pendentes -> permission do agente
└── actions.ts        # novo: chamadas fixas de R1 com a chave de ações
shared/types.ts       # PermissionRequestInfo.actions?, AgentInfo.teamActions?
client/src/ui/        # cartão: botão "pedir revisão"; detalhe: trabalho novo, pausar/retomar/cancelar
```

## Fases de implementação

1. **Base**: papel na ACL, `audit.ts`, guarda das ações (Origin, JSON, papel, conta, limite por usuário),
   `HABBLAUD_TEAM_ORIGIN` e `HABBLAUD_PAPERCLIP_ACTIONS_TOKEN_FILE` na config. Testes: viewer recebe 403 em toda
   rota de ação; Origin errado 403; conta fora da ACL 404.
2. **US1 aprovações**: fonte lê pendentes por empresa a cada rodada; aprovação vira `permission` do agente que pediu
   (`requestedByAgentId`); `POST /api/permissions/:id/decision` -> approve/reject/request-revision; botão "pedir
   revisão" no cartão. Testes com API simulada, incluindo "já resolvida".
3. **US2 mensagem e trabalho**: `canMessage` para agentes do Paperclip quando o usuário é operator;
   `POST /api/messages` -> comentário na issue em andamento + wakeup; sem issue, `409` com a oferta de criar;
   `POST /api/team/agents/:id/issues` -> issue atribuída + wakeup. Idempotência (R8).
4. **US3 controle**: `POST /api/team/agents/:id/{pause,resume}` e `.../cancel`, só admin.
5. **US4 por usuário** (pode virar entrega separada): "Meu dia", Timelapse e push com recorte (R7).

Cada fase: typecheck, i18n, testes focados; suíte inteira no fim; revisão do Codex antes do PR.

## Revisão independente (Perplexity, 2026-12-14) e o que mudou

Adotado:
- **Confused deputy**: alvos resolvidos no servidor a partir do estado da fonte (R9, FR-015); a página nunca manda
  `companyId`, `issueId` nem `runId`.
- **Chave**: testes negativos por rota no ensaio (chave de ações recusada fora das rotas de R1, se houver escopo);
  nenhum proxy genérico; Paperclip só no loopback da VM e pelo túnel dele.
- **CSRF**: `Origin` obrigatório e igual em toda escrita (ausente = 403); conferir no ensaio o `SameSite` do cookie
  do Access; sem CORS.
- **Idempotência e corrida**: trava por (usuário, agente, ação) e chaves derivadas do conteúdo (R8).
- **Etapas parciais**: mensagem com uma chamada só se `resume` acordar o agente; senão, estado parcial explícito.
- **Política por tipo de aprovação**: alto impacto e desconhecido só `admin` (R10, FR-014).
- **Autoria**: sem email no Paperclip; código da ação no texto, ligado ao registro (FR-010).
- **Registro**: id da ação, empresa, alvo, chave de idempotência, erro sanitizado e também tentativas recusadas.
- **Limites**: por usuário e por agente; texto até 20.000 caracteres na mensagem (4.000 nos demais textos).

Não adotado:
- **Token CSRF por sessão**: JSON obrigatório + `Origin` exato já cobre o navegador; token exige mudar o cliente.
- **Cópia do registro fora da VM**: fora da v2; registrado como risco.
- **Fila durável de comandos**: o servidor é um processo só e as chaves derivadas tornam a repetição segura.

## Riscos

- **Chave com escrita no servidor central**: quem tomar a VM decide aprovações. Mitigação: chave só com as ações de
  R1 se o Paperclip permitir escopo (R2), arquivo 600 do usuário do serviço, rotação documentada.
- **Autoria no Paperclip**: cada ação sai com a chave da própria pessoa (`paperclipKey` na ACL), lida do arquivo a
  cada ação (apagar o arquivo revoga). Sem chave, a pessoa só vê; não há chave compartilhada de reserva.
- **Chave de dono no servidor**: criar sempre com restrição (`companyId`), o que tira o poder de administrador da
  instância, e com validade (`scripts/paperclip-link.ts`).
- **Mudança na API do Paperclip**: rotas internas da versão instalada. Mitigação: chamadas isoladas em
  `sources/paperclip/actions.ts`, testes de contrato com a resposta real gravada, versão anotada no research.
- **CSRF**: R4. O Access também exige o cookie dele; sem ele nada chega ao escritório.
- **Registro só na VM**: quem tomar a VM pode apagá-lo.
- **Várias empresas**: a chave restrita vale para uma; com mais de uma, decidir a restrição antes de ligar a conta.

## Complexity Tracking

Sem violação da constituição.
