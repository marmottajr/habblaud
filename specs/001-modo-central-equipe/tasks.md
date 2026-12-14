# Tasks: Modo central da equipe (v1)

- [x] T001 Config do modo equipe com falha fecha (`server/team/config.ts`)
- [x] T002 Validação do JWT do Access (`server/team/access-jwt.ts`)
- [x] T003 ACL com recarga (`server/team/acl.ts`)
- [x] T004 Filtro por lista positiva (`server/team/filter.ts`)
- [x] T005 Listener do modo equipe: origem, GET, JWT, ACL, allowlist, SSE revogável (`server/team/http.ts`)
- [x] T006 `Hub.onFeed` (`server/http/sse.ts`)
- [x] T007 Nome e cargo reais: `MainInput.name` e `deps.identity` (`server/model/office.ts`)
- [x] T008 Identidade do OpenBot pelo `AGENTS.md` (`server/team/identity.ts`)
- [x] T009 Fonte do Paperclip pela API (`server/sources/paperclip/source.ts`)
- [x] T010 Ligação no `server/index.ts`
- [x] T011 Traduções en/es/fr
- [x] T012 Testes: `server/team/team.test.ts`, `server/sources/paperclip/source.test.ts`
- [x] T012a Achados da revisão do Codex: SSE revalidado a cada envio, efeito de sala e títulos de sessão fora,
  push desligado, porta que não abre derruba o processo, PIDs de pastas sincronizadas sem conferência local,
  ACL invalidada por mudança de permissão, Paperclip (pausado sai, lista inválida não esvazia, título com nova
  tentativa, nome e cargo atualizados)
- [ ] T012b Interface: esconder "Meu dia" e "Timelapse" no modo equipe (hoje respondem 404; muda o cliente do upstream)
- [ ] T012c OpenBot: nome e cargo mudados no AGENTS.md só valem para sessões novas
- [ ] T013 Operação na VM: Syncthing, systemd, túnel + Access, ACL, chave do Paperclip (fora do repo)
- [ ] T014 Ensaio do quickstart na VM, inclusive a interface no navegador
