# Contrato HTTP da porta central

Toda requisição: `Cf-Access-Jwt-Assertion` obrigatório e válido (ver research R2).

| Situação | Resposta |
|----------|----------|
| Sem cabeçalho, JWT inválido, vencido, `aud`/`iss` errados, chaves indisponíveis | 401, corpo `{"error": "..."}` sem dado; página: texto fixo de acesso negado |
| JWT válido, email sem regra ou ACL inválida | 403, página "acesso não liberado" |
| JWT válido com regra | segue para a allowlist |

Allowlist (resto = 404):

| Rota | Comportamento |
|------|---------------|
| `GET /`, estáticos do cliente | como o upstream |
| `GET /api/access` | tudo `false` (sem terminal, mensagens, permissões, spawn, world, local) |
| `GET /api/snapshot` | snapshot filtrado pelas contas do usuário |
| `GET /api/stream` | SSE; cada evento `snapshot`, `feed`, `notice` filtrado para o cliente |
| `GET /api/agents/:id` | 404 se o agente não é de conta liberada |
| `GET /api/health` | `{ok: true}` sem lista de fontes |

Métodos diferentes de GET: 405 em qualquer rota da porta central.

Variáveis novas (todas fora do repo):

| Variável | Uso |
|----------|-----|
| `HABBLAUD_TEAM` | `1` liga o modo central (listener próprio) |
| `HABBLAUD_TEAM_PORT` / `HABBLAUD_TEAM_HOST` | porta e endereço do listener (padrão `4749`, `0.0.0.0`) |
| `HABBLAUD_TEAM_PEERS` | IPs de onde a conexão é aceita (o cloudflared), separados por vírgula |
| `HABBLAUD_TEAM_ACCESS_TEAM` | domínio do time do Cloudflare Access (`<time>.cloudflareaccess.com`) |
| `HABBLAUD_TEAM_ACCESS_AUD` | AUD tag da aplicação |
| `HABBLAUD_TEAM_ACL` | caminho do JSON de permissões |
| `HABBLAUD_PAPERCLIP_URL` | base da API do Paperclip (ex.: `http://127.0.0.1:3100`) |
| `HABBLAUD_PAPERCLIP_TOKEN_FILE` | arquivo com a chave de board (modo 600) |
| `HABBLAUD_TEAM_OPENBOT_AGENTS` | pasta com as cópias de `Agents/*/AGENTS.md` |

Com `HABBLAUD_TEAM` ligado, o servidor recusa subir sem `ACCESS_TEAM`, `ACCESS_AUD`, `ACL` e `PEERS`, com a porta
principal fora do loopback, com a porta remota, o World ou os agentes externos ligados.
Origem fora de `PEERS`: 403.
