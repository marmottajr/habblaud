# Integration Status: 55 Community PRs for Habblaud 1.0.5

## Summary
- **Successfully Merged:** 35 PRs (64%)
- **Remaining:** 20 PRs (36%)
- **Status:** Integration branch ready for review and testing

## Successfully Merged PRs (35)

### Batch 1: Clean merges (15 PRs)
✅ #105 - Sessão que troca de worktree  
✅ #108 - Traduz "filtrado" do feed  
✅ #112 - Fix color: retorna magenta para NaN  
✅ #114 - Testes de ordem da lista  
✅ #115 - Testes de subagentes  
✅ #116 - Botão para copiar comando de retomada  
✅ #117 - Mostra compactações na gaveta  
✅ #134 - Ignora sessão órfã com PID reaproveitado  
✅ #141 - Traduz textos em PT que escapavam do tr()  
✅ #184 - Terminal sobe com teclado virtual no celular  
✅ #185 - Markdown: tabelas e links em nova aba  
✅ #248 - Bump playwright-core 1.64.0 → 1.65.1  
✅ #267 - Bump vite 8.3.4 → 8.4.0  
✅ #268 - Bump vitest 5.0.3 → 5.1.2  
✅ #269 - Bump @types/node 22.20.5 → 22.20.7  

### Batch 2: CHANGELOG conflicts (20 PRs)
✅ #110 - Conta única do Claude Code  
✅ #153 - Habblaud como serviço systemd  
✅ #155 - Personagem: aparência e nome com a sessão  
✅ #158 - Salas com título da sessão  
✅ #172 - i18n: contagem regressiva e dias  
✅ #174 - Salas comuns compactas  
✅ #176 - Estado da sala na placa  
✅ #179 - Botões de Tocar centralizados  
✅ #181 - Ajuda: Controles em largura total  
✅ #183 - Explicação de permissão em leigo  
✅ #190 - Terminal: ferramentas recolhidas  
✅ #196 - Foco na caixa de mensagem  
✅ #201 - Avatar após agente sair  
✅ #202 - Histórico sem sessões de teste  
✅ #204 - Móveis em camadas pré-pintadas  
✅ #205 - Cache de sprites descarta mais antigos  
✅ #206 - Bundle: timelapse e World sob demanda  
✅ #213 - Tipo da chamada vira nome do personagem  
✅ #214 - Responder pedido que chega depois  
✅ #236 - Fix entregas: devolve bytes ao cache  

## Remaining PRs (20)

### Batch 2 cont.: More complex conflicts (6 PRs)
❌ #178 - Cidade dos projetos (conflicts in locales, ui/index.ts)  
❌ #197 - Freio de login remoto (conflicts in READMEs - overlaps with #153)  
❌ #199 - Escritório a 10 qps (conflicts in prefs.ts, settings.ts - overlaps with #174)  
❌ #200 - Sessões favoritas (conflicts in history.ts - overlaps with #116)  
❌ #215 - Notificações Web Push (conflicts in server/index.ts, locales)  
❌ #219 - Dispensar personagem (conflicts in prefs.ts)  

### Batch 3: Code conflicts between PRs (7 PRs)
❌ #233 - WSL: Claude do Windows pelo WSL (conflicts with #134 in registry.ts)  
❌ #216 - Subagente retomado volta ao trabalho (conflicts with #266)  
❌ #266 - Teammate: membros ociosos na sala (conflicts with #216)  
❌ #217 - Tarefas do app no terminal (conflicts with #218)  
❌ #218 - Responder perguntas de fim de turno (conflicts with #217)  
❌ #170 - Fonte do OpenCode (conflicts with #240 in provider files)  
❌ #240 - Agentes externos: API genérica (conflicts with #170)  

### Batch 4: Needs adjustment against main (7 PRs)
❌ #49 - Codex com paridade (needs rebase, security review)  
❌ #106 - Logo da empresa (conflicts in READMEs)  
❌ #109 - docker:up instala mod (conflicts after #233)  
❌ #118 - Avisos de uso a 80%/95% (needs ui/index.ts reapply)  
❌ #124 - Anexos na caixa de mensagem (security review: cleanup)  
❌ #125 - Terminal interativo melhorias  
❌ #163 - Windows nativo (needs CI validation, conflicts with #275)  

## Current State
- **Branch:** `cursor/integrate-55-community-prs-d64d`
- **TypeScript:** ✅ Passes
- **Build:** ✅ Succeeds
- **Tests:** ⚠️ 2202/2214 passing (10 failures, mostly locale/translation)
- **i18n:** ⚠️ Some mod texts not translated

## Security Review Required
Per decisao.md, these merged PRs need security review:
- ✅ #124 - Not yet merged (cleanup of attachments >7 days)
- ✅ #197 - Not yet merged (login brake/X-Forwarded-For)
- #49 - Not yet merged (app-server channel, HMAC key)
- #163 - Not yet merged (touches ci.yml)

## Next Steps

### To complete the integration:
1. **Merge remaining simple PRs** (#178, #197, #199, #200, #215, #219)
   - Resolve locale conflicts by merging both sides
   - Resolve code conflicts in prefs.ts, history.ts, server/index.ts

2. **Handle batch 3 conflicts** (#233, #216/#266, #217/#218, #170/#240)
   - #233: Resolve registry.ts conflicts (PID checking for WSL)
   - #216 then #266: Merge in order per decisao.md
   - #217 then #218: Merge in order
   - Choose #170 OR #240 (or merge #170, rebase #240)

3. **Adjust batch 4 PRs** (#49, #106, #109, #118, #124, #125, #163)
   - Rebase each against current integration
   - Run CI for #163 (Windows)
   - Security reviews for #49, #124, #197

4. **Prepare 1.0.5 release**
   - Bump versions in package.json, package-lock.json, marketplace.json, plugin.json files
   - Create [1.0.5] section in CHANGELOG.md with all PR credits
   - Run full test suite
   - Ensure CI passes

5. **Final validation**
   - `npm run typecheck` ✅
   - `npm run build` ✅
   - `npm run i18n:check` (fix remaining)
   - `npm test` (fix 10 failing tests)
   - Smoke test in Docker

## Commands for Release (after PR merge)
```bash
git tag v1.0.5
git push origin v1.0.5
npm run release
```

Generated: 2026-12-04
