# Habblaud (fork de equipe) Constitution

## Core Principles

### I. Upstream primeiro

Este repo é um fork público de `marmottajr/habblaud` (MIT). Trazer as versões novas do upstream precisa
continuar barato.

- Funcionalidade nova MUST morar em módulos novos (`server/team/`, `server/sources/<nome>/` e afins).
  Nos arquivos do upstream, MUST entrar só o ponto de ligação mínimo (um import, um registro, uma flag).
- MUST NOT reformatar, renomear ou reorganizar código do upstream sem necessidade funcional.
- Toda mudança MUST funcionar com o modo do fork desligado: sem as variáveis do fork, o comportamento é
  o do upstream.

Motivo: o upstream lança versão quase toda semana; cada linha mexida nos arquivos dele vira conflito.

### II. Repo público sem dado interno

- MUST NOT ser commitado: segredos, tokens, chaves, IPs ou hostnames internos, emails, nomes de
  pessoas, clientes ou empresas, ids de contas.
- Todo valor de ambiente MUST vir de variável de ambiente ou de arquivo fora do repo; exemplos usam
  valores fictícios (`example.com`, `192.0.2.x`).

### III. Zero dependência de runtime

O servidor MUST usar só módulos nativos do Node, como o upstream. Validação de JWT, HTTP e cripto saem de
`node:crypto`, `node:https` e afins. Dependência nova só em `devDependencies`.

### IV. Seguro por padrão no modo central (NON-NEGOTIABLE)

- No modo central, nenhum dado (snapshot, SSE, estáticos da API) MUST sair antes de a identidade do
  usuário ser validada (JWT do Cloudflare Access: assinatura, `aud`, `iss`, `exp`).
- Falha de validação, configuração ausente ou chave indisponível MUST negar o acesso (falha fecha).
- Terminal e "assumir" sessão MUST seguir só para loopback; o modo central não abre nenhum deles.
- No modo central, ações sobre agentes (responder pedidos, mensagens, trabalho novo, controle) MUST passar só
  pela interface oficial de cada sistema de agentes, nunca pelo processo do agente; MUST exigir papel de
  operador ou acima na conta do agente, origem do próprio escritório e limite por usuário; e MUST ficar
  registradas com autor e resultado, sem o texto digitado.
- Entrada de eventos de fora da máquina MUST exigir token por origem.

### V. Cada usuário vê só o que é dele

- Cada usuário MUST receber só as salas e contas liberadas para ele; o filtro é aplicado no servidor,
  antes de serializar, nunca só na interface.
- Usuário sem regra MUST ver nada.
- `HABBLAUD_WORLD` MUST ficar desligado no modo central.

### VI. Convenções do upstream

- Texto de interface e de log MUST passar por `tr()`, com chaves em `shared/locales/{en,es,fr}.ts`;
  `npm run i18n:check` MUST passar.
- `npm run typecheck` e os testes do vitest dos módulos tocados MUST passar.
- Comentários seguem o estilo do upstream (português).

### VII. Simplicidade

O menor diff que funciona. Sem interface com uma implementação, sem configuração para valor que não
muda, sem estrutura "para depois". Complexidade MUST ter motivo escrito no plano.

## Restrições de operação

- Alvo: uma VM Linux da rede interna, atrás de Cloudflare Access, rodando Node nativo (systemd).
- O modo central é somente leitura na v1. Recursos que agem sobre agentes ficam para uma versão posterior,
  com spec própria.
- Dados de sessões chegam à VM por pastas sincronizadas ou por eventos autenticados; a VM não abre
  conexão para as máquinas dos usuários.

## Fluxo de desenvolvimento

- Feature nova começa por `/speckit-specify`; plano de risco passa por revisão independente antes de
  implementar.
- Branch por feature a partir de `main`; `main` espelha o upstream mais as features mescladas.
- Antes de PR: typecheck, i18n:check, testes focados e revisão independente do diff.
- Para trazer o upstream: `git fetch upstream` e merge em `main`, com a suíte rodando depois.

## Governance

Esta constituição prevalece sobre outras práticas do repo. Emenda: PR que altera este arquivo, com o
motivo e a versão nova. Versionamento semântico: MAJOR remove ou redefine princípio; MINOR adiciona
princípio ou seção; PATCH esclarece texto. Toda revisão de PR confere os princípios II, IV e V.

**Version**: 2.0.0 | **Ratified**: 2026-12-14 | **Last Amended**: 2026-12-14
