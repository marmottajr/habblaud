# Quickstart: validar o modo central

## Testes automatizados (locais)

```bash
npm run typecheck
npx vitest run server/team server/sources/paperclip server/test
npm run i18n:check
```

Cobrem: JWT (válido, vencido, `aud` errado, assinatura errada, `kid` desconhecido, chaves fora do ar), ACL (válida,
inválida, ausente, recarga), filtro do snapshot/feed/notice por conta, allowlist (404/405), fonte do Paperclip com
API simulada, resolvedor de identidade do OpenBot, e a suíte do upstream sem `HABBLAUD_TEAM` (SC-005).

## Ensaio na VM central

1. Syncthing da VM do OpenBot com as pastas de sessão e os `AGENTS.md` chegando (contagem de arquivos igual). Na pasta
   `sessions/` do Claude, ignorar `*.key` nos dois lados: são chaves locais de sessão e o escritório não precisa delas.
2. Serviço com `HABBLAUD_TEAM=1`; `curl` na porta central sem cabeçalho: 401 sem dado.
3. Navegador pelo endereço público, como administrador: agentes do Paperclip na sala da empresa, com nome e cargo;
   um agente do OpenBot ativo aparece em até 30 s com o nome do `AGENTS.md`.
4. Como usuário restrito ao Paperclip: nenhuma sala nem agente do OpenBot; conferir também o JSON de
   `/api/snapshot` e os eventos de `/api/stream` pelo DevTools.
5. Tentar `POST /api/messages`, `/api/pty`, `/api/permissions/...`: 405/404.
6. Remover o usuário da ACL e recarregar: página "acesso não liberado".
