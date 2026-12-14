# Implementation Plan: Modo central da equipe (v1, só leitura)

**Branch**: `feat/equipe-central` | **Date**: 2026-12-14 | **Spec**: [spec.md](spec.md)
**Input**: Feature specification from `/specs/001-modo-central-equipe/spec.md`

## Summary

Um Habblaud na VM do Paperclip, acessado só pela porta remota do upstream atrás do Cloudflare Access. A porta
remota troca o login por senha pela validação do JWT do Access, fica só de leitura e só atende uma allowlist de
rotas; cada cliente recebe snapshot, feed e avisos filtrados pelas contas que a ACL libera para o email dele. Os
agentes do Paperclip entram por uma fonte nova que lê a API do Paperclip; os do OpenBot, pelas cópias das pastas de
sessão que o Syncthing traz da outra VM, com nome e cargo lidos do `AGENTS.md` de cada agente.

## Technical Context

**Language/Version**: TypeScript 7 (como o upstream), Node 24 (VM: 26.14)
**Primary Dependencies**: nenhuma nova; só módulos do Node (`node:crypto`, `fetch` nativo)
**Storage**: arquivos: ACL JSON e chave do Paperclip fora do repo; nada novo em `~/.habblaud`
**Testing**: vitest (`server/**/*.test.ts`), typecheck, i18n:check
**Target Platform**: VM Linux, systemd, atrás de cloudflared + Cloudflare Access
**Project Type**: web service + SPA (estrutura do upstream)
**Performance Goals**: agente novo visível em até 30 s (SC-001); polling do Paperclip a cada 10 s
**Constraints**: VM com 3,7 GB de RAM dividida com o Paperclip; falha fecha; zero dependência de runtime
**Scale/Scope**: 2 a 5 usuários, ~25 agentes do OpenBot, agentes do Paperclip de 1 a 3 empresas

## Constitution Check

| Princípio | Como o plano cumpre |
|-----------|---------------------|
| I. Upstream primeiro | Código novo em `server/team/` e `server/sources/paperclip/`. Toques no upstream: `MainInput.name` e o resolvedor em `office.ts`; troca do gate em `remote.ts`/`index.ts`; filtro por cliente em `http/sse.ts`; allowlist em `http/app.ts`. Cada toque é uma ligação curta, coberta por teste. |
| II. Repo público | Endereços, emails, AUD, time e chave só em variáveis e arquivos fora do repo; testes com `example.com`. |
| III. Zero dependência | JWT com `node:crypto`; HTTP com `fetch`. |
| IV. Seguro por padrão | JWT em toda requisição, falha fecha, `REMOTE_ALLOW=none` forçado, allowlist com 404 no resto, só GET. |
| V. Cada um vê o seu | Filtro no servidor por cliente (snapshot, SSE, detalhe); ACL vazia = nada; World desligado. |
| VI. Convenções | Mensagens novas via `tr()` com chaves en/es/fr. |
| VII. Simplicidade | Reaproveita a porta remota, `HABBLAUD_CLAUDE_DIRS`/`CODEX_DIRS` e `RoomAliases`; sem tela de gestão de usuários. |

Resultado: sem violações. Reavaliado depois do design: sem mudança.

## Project Structure

### Documentation (this feature)

```text
specs/001-modo-central-equipe/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/central-http.md
└── tasks.md            # /speckit-tasks
```

### Source Code (repository root)

```text
server/team/
├── config.ts           # lê e valida HABBLAUD_TEAM_* (recusa subir incompleto)
├── access-jwt.ts       # validação do Cf-Access-Jwt-Assertion (chaves em cache, falha fecha)
├── acl.ts              # TeamAcl: leitura, validação, recarga por mtime
├── filter.ts           # filtra OfficeSnapshot, FeedItem[] e Notice por conjunto de contas
├── gate.ts             # gate da porta central: JWT -> email -> contas; allowlist; só GET
├── identity.ts         # resolvedor de identidade (OpenBot: AGENTS.md; Paperclip: fornecido pela fonte)
└── *.test.ts

server/sources/paperclip/
├── client.ts           # GETs na API do Paperclip (empresas, agentes, live-runs, issue)
├── source.ts           # AgentSource: polling de 10 s, addMain/setStatus/addActivity no Office
└── *.test.ts

# Toques no upstream (mínimos)
server/model/office.ts  # MainInput.name opcional; deps.identity?(cwd) em addMain; nome de sala do resolvedor
server/http/remote.ts   # aceita um gate injetado no lugar do login por senha
server/http/sse.ts      # Hub: filtro por cliente (função opcional por requisição)
server/http/app.ts      # snapshot e agents/:id passam pelo filtro quando a requisição é central
server/index.ts         # liga config, gate, fonte do Paperclip e resolvedor quando HABBLAUD_TEAM=1
shared/locales/*.ts     # chaves novas
```

**Structure Decision**: estrutura do upstream; tudo do fork em `server/team/` e `server/sources/paperclip/`.

## Fases de implementação

1. **Base do modo central** (P1, sem dado novo): `config.ts`, `access-jwt.ts`, `acl.ts`, `gate.ts`, troca do gate na
   porta remota, allowlist. Aceite: 401/403/404/405 do contrato, testes de JWT e ACL.
2. **Filtro por usuário** (P1): `filter.ts`, Hub por cliente, snapshot e detalhe filtrados. Aceite: teste com duas
   ACLs e um office com contas mistas; nenhum item de conta não liberada no JSON nem no SSE.
3. **Identidade** (P1): `MainInput.name`, resolvedor no `Office`, leitor de `AGENTS.md`. Aceite: sessão com `cwd`
   de um agente do OpenBot aparece com nome, cargo e sala certos; sem resolvedor, comportamento do upstream.
4. **Fonte do Paperclip** (P1): `client.ts` e `source.ts`. Aceite: com API simulada, agentes aparecem ociosos, passam a
   trabalhar com execução em andamento e mostram a issue; falha da API não derruba o servidor e só avisa uma vez.
5. **Operação** (fora do repo): Syncthing das pastas, unit do systemd, rota no túnel e aplicação no Access, ACL e
   chave do Paperclip. Aceite: quickstart na VM.

## Revisão independente (Perplexity, 2026-12-14) e o que mudou

Adotado:

- **SSE revogável**: cada stream fecha no `exp` do JWT (teto de 1 h) e é reavaliada quando a ACL recarrega; usuário
  que perdeu acesso tem a stream encerrada na hora. O cliente reconecta e passa pelo gate de novo.
- **Filtro por lista positiva**: o snapshot do usuário é montado campo a campo (salas, contas e `meta` só com campos
  conhecidos; `meta.sources` sai). Campo novo do upstream não aparece até ser classificado. Teste com dados-canário
  de duas contas, conferindo o JSON serializado inteiro.
- **JWT estrito**: 3 segmentos base64url, verificação sobre os bytes originais `header.payload`, `alg=RS256`, `kid`
  conhecido, `iss` igual ao configurado, `aud` (texto ou lista) contendo o AUD, `exp`/`nbf` numéricos, `email`
  presente, `type=app` quando vier. JWKS com timeout, limite de tamanho, refresh periódico e em `kid` novo (1/min);
  resposta ruim não apaga o cache bom; cache frio sem JWKS = nega.
- **Rede**: a porta central aceita conexão só do IP do cloudflared (firewall na VM + checagem do IP de origem no
  servidor) e o túnel liga "Protect with Access" (validação também no cloudflared).
- **Rotas**: casamento exato de método e caminho antes de qualquer handler; `HEAD` e `OPTIONS` negados; respostas
  com `Cache-Control: no-store`.
- **ACL**: recarga por `mtime`+`size`+`ino`, aplicada a requisições novas e streams abertas.
- **Paperclip**: cache de issue chaveado por empresa+issue, guardando só o título; o ensaio confere que a chave usada
  recebe 403 numa mutação. Se a versão instalada não tiver papel que negue escrita, a chave fica num arquivo 600 lido
  só pelo serviço e o risco vai registrado.
- **Textos de origem**: nome e cargo do `AGENTS.md` são só exibição (até 40 e 60 caracteres, uma linha, texto puro).
  A conta, que decide quem vê, vem da pasta sincronizada, nunca do `AGENTS.md`.

Não adotado:

- **Exportador separado com schema próprio** (sugestão d): o filtro por lista positiva dentro do servidor dá a mesma
  garantia sem um segundo serviço nem um segundo frontend.
- **Não sincronizar transcripts**: o Habblaud precisa deles para mostrar atividade; a cópia fica na rede interna, numa
  pasta legível só pelo usuário do serviço.

## Riscos

- **Rebase do upstream**: os toques em `remote.ts`, `sse.ts`, `app.ts` e `office.ts` são os pontos de conflito;
  mantê-los como ligações de 1 a 5 linhas.
- **Chave do Paperclip com escrita**: a chave de board herda o acesso do usuário. Mitigação: usuário dedicado com o
  menor papel que lê runs; a fonte só faz GET; arquivo 600.
- **JWKS fora do ar**: acesso negado até voltar (falha fecha). É o comportamento desejado.
- **RAM da VM**: medir o consumo do Habblaud com as fontes ligadas antes de expor.
- **Rotas novas do upstream**: a allowlist garante que rota nova nasça bloqueada no modo central.

## Complexity Tracking

Sem violações a justificar.
