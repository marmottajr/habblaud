# Data Model: Modo central da equipe (v1)

## TeamAcl (arquivo `HABBLAUD_TEAM_ACL`, fora do repo, modo 600)

```json
{
  "users": {
    "admin@example.com": { "accounts": "*" },
    "vendas@example.com": { "accounts": ["paperclip-exp"] }
  }
}
```

- `users`: chave = email em minúsculas. `accounts`: `"*"` ou lista de ids de conta (`AccountInfo.id`).
- Validação: objeto, emails com `@`, listas de texto. Qualquer erro = ACL vazia (ninguém vê) + aviso no log.
- Recarga: no próximo acesso depois de o `mtime` mudar.

## Identity (resolvida em memória, por `cwd`)

| Campo | Origem |
|-------|--------|
| `name` | OpenBot: texto antes de ` — ` na 1ª linha do `AGENTS.md`; Paperclip: `agents.name` |
| `role` | OpenBot: texto depois de ` — `; Paperclip: `agents.title` ou, sem ele, `agents.role` |
| `roomName` | OpenBot: o `name`; Paperclip: nome da empresa |

Sem identidade: comportamento do upstream (nome sorteado, cargo "Agente principal", sala pelo nome da pasta).

## Conta (AccountInfo, upstream)

| id | Origem |
|----|--------|
| `paperclip-<prefixo>` | uma por empresa do Paperclip: prefixo das issues em minúsculas (ex.: `paperclip-exp`); sem prefixo, `paperclip-<companyId>` |
| basename da pasta do Claude Code | cópia do `~/.claude` do OpenBot (ex.: `.claude-openbot`) |
| basename da pasta do Codex | cópia do `~/.codex` do OpenBot |

## Agente do Paperclip -> AgentInfo

| AgentInfo | Paperclip |
|-----------|-----------|
| `id` | `paperclip:<agentId>` |
| `sessionId` | `paperclip:<agentId>` |
| `account` | `paperclip-<prefixo>` da empresa do agente |
| `cwd` (sala) | `/paperclip/<companyId>` (caminho virtual, só chave de sala) |
| `name`, `role` | Identity acima |
| `status` | `working` com execução em `live-runs`; `idle` sem; agente com `status` pausado/terminado não aparece |
| `activity` | título da issue da execução em andamento (`kind: 'plan'`) |

Transições: idle -> working quando surge execução; working -> idle quando ela some de `live-runs`; agente removido
do Paperclip -> sai do escritório.

## CentralRequest (por requisição na porta central)

- `email`: do JWT validado.
- `accounts`: conjunto liberado pela TeamAcl (vazio = 403 com página "acesso não liberado").
