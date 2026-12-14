# Research: Modo central da equipe (v1)

Fatos verificados em 2026-12-14 no código do upstream (v1.0.9, `c6b5362`) e nas VMs de destino.

## R1. Porta de entrada: listener próprio do modo equipe

> **Revisto na implementação (2026-12-14):** em vez de trocar o login da porta remota, o modo equipe tem um listener
> próprio (`server/team/http.ts`, `HABBLAUD_TEAM_PORT`, padrão 4749) que responde as rotas da allowlist por conta
> própria. Assim `server/http/remote.ts` não é tocado, e o servidor recusa subir com a porta remota ligada. O texto
> abaixo é a decisão original.


- **Decision**: o modo central usa a porta remota que o upstream já tem (`server/http/remote.ts`), trocando o login
  por senha pela validação do JWT do Cloudflare Access, com `HABBLAUD_REMOTE_ALLOW=none`. A porta principal continua
  só no loopback.
- **Rationale**: o upstream já separa "local" de "remoto" pela porta em que a conexão chegou (nunca pelo Host),
  marca a requisição como remota e já corta terminal, permissões, mensagens e spawn pelas features da porta
  (`RemoteFeature`, `app.ts:301`). Reaproveitar dá FR-009 de graça e mexe pouco nos arquivos do upstream.
- **Alternatives**: middleware novo na porta principal (precisaria abrir a porta para a rede e reimplementar o corte
  de features); proxy reverso separado (mais um processo, e o filtro por usuário continua precisando estar no
  servidor).

## R2. Validação do JWT do Cloudflare Access sem dependência

- **Decision**: `node:crypto` (`createPublicKey({ key: jwk, format: 'jwk' })` + `verify('RSA-SHA256', ...)`), chaves
  de `https://<time>.cloudflareaccess.com/cdn-cgi/access/certs` buscadas com `fetch` nativo, guardadas em memória e
  renovadas quando aparece um `kid` desconhecido (no máximo 1 busca por minuto). Confere `alg=RS256`, `aud`
  (AUD tag da aplicação), `iss` (URL do time), `exp` e `nbf` com 60 s de folga. Lê só o cabeçalho
  `Cf-Access-Jwt-Assertion`; o cookie `CF_Authorization` não é aceito.
- **Rationale**: constituição III (zero dependência) e IV (falha fecha). A Cloudflare documenta validar o cabeçalho
  em toda requisição de origem.
- **Alternatives**: biblioteca `jose` (dependência de runtime); confiar só em `Cf-Access-Authenticated-User-Email`
  (qualquer um na rede forja o cabeçalho).
- **A validar na implementação**: formato exato das chaves do endpoint de certs (campo `keys` com JWKs RSA), conferido
  contra a documentação atual da Cloudflare antes de codar.

## R3. Agentes do Paperclip vêm da API, não de arquivo

- **Decision**: uma fonte nova (`server/sources/paperclip/`) consulta a API do Paperclip a cada 10 s:
  `GET /api/companies` (empresas visíveis), `GET /api/companies/:id/agents` (`name`, `role`, `title`, `status`) e
  `GET /api/companies/:id/live-runs` (execuções em andamento, com `agentId` e `issueId`). O título da issue vem de
  `GET /api/issues/:id`, com cache por id.
- **Rationale**: verificado na VM do Paperclip: as execuções dos agentes vão para
  `~/.paperclip/instances/default/data/run-logs/<empresa>/<agente>/<run>.ndjson`; o `~/.claude/projects` do usuário
  do Paperclip só tem sessões manuais. Rotas conferidas em `@paperclipai/server/dist/routes/agents.js`
  (`/companies/:companyId/agents`, `/companies/:companyId/live-runs` na linha 6229). Colunas `name`, `role`, `title`
  em `@paperclipai/db/dist/schema/agents.js`.
- **Auth**: chave de API de board (`Authorization: Bearer`, resolvida em `middleware/auth.js` por
  `findBoardApiKeyByToken`), de um usuário do Paperclip só com acesso de leitura às empresas que devem aparecer,
  opcionalmente presa a uma empresa. Chamada para `http://127.0.0.1:3100` (mesma VM). A fonte só faz GET.
- **A validar**: como gerar a chave de board na versão instalada e se o guard de hostname privado aceita
  `127.0.0.1` como Host.
- **Alternatives**: ler os `run-logs` em disco (formato interno, sem nome nem cargo, quebra a cada versão);
  webhooks do Paperclip (precisaria de uma rota de entrada no Habblaud).

## R4. Nome e cargo dos agentes do OpenBot

- **Decision**: cada agente do OpenBot trabalha numa pasta própria (`.../OpenBot/Agents/agent-<uuid>`, que é o `cwd`
  da sessão) e a primeira linha do `AGENTS.md` dela segue `# <Nome> — <cargo>` (conferido nas 22 pastas da VM do
  OpenBot, ex.: `# QA — Qualidade e validação`). O Syncthing leva também esses `AGENTS.md` (só eles) para a VM
  central; um resolvedor de identidade lê o nome e o cargo pelo `basename` do `cwd`.
- **Rationale**: sem cadastro manual; o nome segue o OpenBot quando o agente é renomeado.
- **Alternatives**: cadastro JSON uuid -> nome (manual, desatualiza); renomear salas e personagens pela interface
  (manual e sem cargo).

## R5. Onde aplicar nome, cargo e nome da sala

- **Decision**: um resolvedor opcional de identidade no `Office` (`deps.identity?(cwd)`), consultado em `addMain`:
  quando devolve `{ name, role }`, o personagem usa esse nome (no lugar do sorteio de `names.assign`) e esse cargo;
  o nome da sala vem do mesmo resolvedor, como os `defaults` que `RoomAliases` já aceita. A fonte do Paperclip passa
  `name` direto em `MainInput` (campo opcional novo).
- **Rationale**: um ponto só cobre Claude Code, Codex e Paperclip; toque no upstream fica em `office.ts`
  (`addMain`) e `MainInput`.

## R6. Filtro por usuário

- **Decision**: o snapshot sai de `office.snapshot()` uma vez e é filtrado por cliente: o `Hub` (`http/sse.ts`)
  guarda, por cliente, o conjunto de contas liberadas e manda a cada um o snapshot filtrado (agentes por `account`,
  salas que ficaram com algum agente visível, `accounts` e `meta.sources` filtrados); `FeedItem` por `account`;
  `Notice` pelo agente (`agentId` -> conta) e descartado quando não tem agente. `GET /api/snapshot` e
  `GET /api/agents/:id` usam o mesmo filtro.
- **Allowlist da porta central** (falha fecha): página e estáticos, `/api/access`, `/api/snapshot`, `/api/stream`,
  `GET /api/agents/:id` (filtrado) e `/api/health` mínimo. Todo o resto responde 404, inclusive `/api/stats*`,
  `/api/timeline*`, `/api/sessions*`, `/api/deliveries*`, `/api/projects`, `/api/world*` e `/api/push*`.
- **Permissões**: arquivo JSON fora do repo (`HABBLAUD_TEAM_ACL`), relido quando o `mtime` muda; inválido = ninguém
  vê nada.

## R7. Transporte das sessões do OpenBot

- **Decision**: Syncthing da VM do OpenBot para a VM central, pastas só de envio na origem e só de recebimento no
  destino: `~/.claude/projects`, `~/.claude/sessions`, `~/.codex/sessions` do usuário do OpenBot e os
  `Agents/*/AGENTS.md`. Volume medido: 33 MB em `.claude/projects`.
- **Rationale**: o Syncthing já roda na VM do OpenBot; zero código. O Habblaud aponta para as cópias por
  `HABBLAUD_CLAUDE_DIRS` e `HABBLAUD_CODEX_DIRS` (já existem: `server/accounts/detect.ts:161`,
  `server/sources/codex/accounts.ts:54`).
- **Ponto aberto**: `HABBLAUD_CLAUDE_DIRS` espera uma pasta de config (com `projects/` dentro); a cópia recebida
  precisa ter essa forma (`/srv/habblaud/openbot/.claude/projects`).

## R8. Fora do escopo confirmado

- Estatísticas do dia e timelapse no modo central (misturam contas): indisponíveis na v1.
- "Precisa de você" vindo de hooks: não existe no modo central (sem mod instalado nas VMs).
