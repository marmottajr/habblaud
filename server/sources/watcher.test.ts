// Integração: registro + transcript + subagentes em um config dir temporário.
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentInfo, Notice } from '../../shared/types';
import { AccountsService } from '../accounts/service';
import { setQuiet } from '../log';
import { NameStore } from '../model/names';
import { Office } from '../model/office';
import { appendLines, L, tempDir, writeLines } from '../test/fixtures';
import { ClaudeWatcher, encodeCwd } from './watcher';

setQuiet(true);

const CWD = '/projetos/loja';

function setup(opts: { tailBytes?: number; platform?: NodeJS.Platform; windows?: Map<string, number> } = {}) {
  const tmp = tempDir();
  const home = tmp.dir;
  const dir = join(home, '.claude');
  mkdirSync(join(dir, 'sessions'), { recursive: true });
  mkdirSync(join(dir, 'projects'), { recursive: true });
  let clock = Date.now();
  const now = () => clock;
  const late: { office?: Office } = {};
  const accounts = new AccountsService({
    dirs: [dir],
    home,
    env: {},
    now,
    onChange: () => late.office?.markDirty(),
  });
  const office = new Office({
    names: new NameStore(null),
    version: 'teste',
    startedAt: clock,
    accounts: (s) => accounts.list(s),
    sources: () => [],
    accountName: (id) => accounts.find(id)?.detected.name,
    now,
  });
  late.office = office;
  const alive = new Set<number>();
  const windowsAlive = new Set<number>();
  const watcher = new ClaudeWatcher({ accounts, office, inDocker: false, now, isAlive: (pid) => alive.has(pid), isWindowsAlive: (pid) => windowsAlive.has(pid), watch: false, tailBytes: opts.tailBytes, platform: opts.platform, contextWindows: opts.windows && { get: (id) => opts.windows!.get(id) } });
  const notices: Notice[] = [];

  const ctx = {
    tmp,
    dir,
    office,
    watcher,
    windowsAlive,
    advance(ms: number) {
      clock += ms;
    },
    now,
    openSession(pid: number, sessionId: string, extra: Record<string, unknown> = {}) {
      alive.add(pid);
      writeFileSync(
        join(dir, 'sessions', `${pid}.json`),
        JSON.stringify({ pid, sessionId, cwd: CWD, startedAt: clock - 60_000, kind: 'interactive', status: 'busy', ...extra }),
      );
    },
    closeSession(pid: number) {
      alive.delete(pid);
      rmSync(join(dir, 'sessions', `${pid}.json`));
    },
    transcript(sessionId: string) {
      return join(dir, 'projects', encodeCwd(CWD), `${sessionId}.jsonl`);
    },
    subFile(sessionId: string, agentId: string, meta: Record<string, unknown>, lines: string[], runId?: string, cwd = CWD) {
      const base = join(dir, 'projects', encodeCwd(cwd), sessionId, 'subagents', ...(runId ? ['workflows', runId] : []));
      mkdirSync(base, { recursive: true });
      writeFileSync(join(base, `agent-${agentId}.meta.json`), JSON.stringify(meta));
      const path = join(base, `agent-${agentId}.jsonl`);
      writeLines(path, lines);
      return path;
    },
    poll() {
      watcher.poll();
      office.tick();
      notices.push(...office.commit().notices);
    },
    agents(): AgentInfo[] {
      return office.commit().snapshot.agents;
    },
    agent(id: string): AgentInfo | undefined {
      return office.commit().snapshot.agents.find((a) => a.id === id);
    },
    notices,
  };
  return ctx;
}

type Ctx = ReturnType<typeof setup>;

describe('ClaudeWatcher', () => {
  let c: Ctx;
  beforeEach(() => {
    c = setup();
  });
  afterEach(() => {
    c.watcher.stop();
    c.tmp.cleanup();
  });

  function bootWithSession(pid = 100, sid = 'sess-a') {
    writeLines(c.transcript(sid), [
      L.raw('ai-title', { aiTitle: 'Carrinho de compras' }),
      L.prompt('Arruma o total do carrinho', { at: c.now() - 5000 }),
      L.assistant([L.tool('r1', 'Read', { file_path: `${CWD}/src/Cart.tsx` })], { at: c.now() - 4000 }),
    ]);
    c.openSession(pid, sid);
    c.watcher.boot();
    c.notices.push(...c.office.commit().notices);
    return `.claude:${pid}`;
  }

  it('sessão do Claude Code do Windows (vista pelo WSL): sala no caminho montado e transcript na pasta do Windows', () => {
    c.watcher.stop();
    // O cenário é o Habblaud no WSL. No runner Windows a sessão win32 é local, então o teste declara a plataforma linux.
    c = setup({ platform: 'linux' });
    const winCwd = 'C:\\Users\\Fulano\\loja';
    writeLines(join(c.dir, 'projects', encodeCwd(winCwd), 'sess-w.jsonl'), [L.raw('ai-title', { aiTitle: 'Loja no Windows' })]);
    c.windowsAlive.add(300);
    writeFileSync(
      join(c.dir, 'sessions', '300.json'),
      JSON.stringify({ pid: 300, sessionId: 'sess-w', cwd: winCwd, startedAt: c.now() - 60_000, status: 'busy', pidDomain: 'win32:fulano' }),
    );
    c.watcher.boot();
    expect(c.agent('.claude:300')).toMatchObject({ kind: 'main', title: 'Loja no Windows', roomId: '/mnt/c/Users/Fulano/loja' });
    expect(c.office.commit().snapshot.rooms[0]).toMatchObject({ name: 'loja' });
    c.windowsAlive.delete(300);
    c.advance(60_000);
    c.poll();
    c.advance(60_000);
    c.poll();
    expect(c.agent('.claude:300')?.status).toBe('offline');
  });

  it('contexto do principal: tokens da última resposta, janela só quando o Claude Code informa, e cai na compactação', () => {
    c.watcher.stop();
    const windows = new Map<string, number>();
    c = setup({ windows });
    const use = (cacheRead: number) => ({ input_tokens: 2, output_tokens: 9, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: 1_000 });
    writeLines(c.transcript('sess-c'), [
      L.prompt('oi', { at: c.now() - 5000 }),
      L.assistant([L.text('olá')], { at: c.now() - 4000, msgId: 'm1', usage: use(150_000) }),
    ]);
    c.openSession(100, 'sess-c');
    c.watcher.boot();
    expect(c.agent('.claude:100')?.context).toEqual({ tokens: 151_002 });
    // A janela chega pelo statusline, sem linha nova no transcript.
    windows.set('sess-c', 200_000);
    c.poll();
    expect(c.agent('.claude:100')?.context).toEqual({ tokens: 151_002, window: 200_000 });
    appendLines(c.transcript('sess-c'), [L.system('compact_boundary', { compactMetadata: { trigger: 'auto', preTokens: 151_002, postTokens: 20_000 } })]);
    c.poll();
    expect(c.agent('.claude:100')?.context).toEqual({ tokens: 20_000, window: 200_000 });
    // O subagente não tem a barra.
    c.subFile('sess-c', 'x1', { agentType: 'Explore', description: 'procura' }, [L.assistant([L.text('achei')], { agentId: 'x1', msgId: 's1', usage: use(9_000) })]);
    appendLines(c.transcript('sess-c'), [L.assistant([L.tool('t1', 'Agent', { description: 'procura', subagent_type: 'Explore', prompt: 'x' })], { msgId: 'm2', usage: use(20_000) })]);
    c.poll();
    const sub = c.agents().find((a) => a.kind === 'sub');
    expect(sub).toBeDefined();
    expect(sub?.context).toBeUndefined();
    expect(c.agent('.claude:100')?.context).toEqual({ tokens: 21_002, window: 200_000 });
  });

  it('boot: sessão aberta vira agente principal com sala, título e atividade, sem avisos', () => {
    const id = bootWithSession();
    const snap = c.office.commit().snapshot;
    expect(snap.rooms).toHaveLength(1);
    expect(snap.rooms[0]).toMatchObject({ id: CWD, name: 'loja', slot: 0 });
    const a = c.agent(id)!;
    expect(a).toMatchObject({ kind: 'main', status: 'working', title: 'Carrinho de compras', role: 'Agente principal', account: '.claude', roomId: CWD });
    expect(a.activity?.text).toBe('Lendo Cart.tsx');
    expect(snap.accounts[0]).toMatchObject({ id: '.claude', short: 'A', sessions: 1 });
    expect(c.notices).toEqual([]);
    expect(c.office.recentFeed(10).map((f) => f.activity.kind)).toEqual(['prompt', 'read']);
  });

  it('acompanha appends do transcript e o status do registro', () => {
    const id = bootWithSession();
    appendLines(c.transcript('sess-a'), [L.assistant([L.tool('e1', 'Edit', { file_path: `${CWD}/src/Cart.tsx` })])]);
    c.poll();
    expect(c.agent(id)!.activity?.text).toBe('Editando Cart.tsx');
    c.openSession(100, 'sess-a', { status: 'waiting', waitingFor: 'permission' });
    c.poll();
    expect(c.agent(id)).toMatchObject({ status: 'waiting', waitingFor: 'aprovar uma permissão' });
    expect(c.notices.at(-1)?.text).toMatch(/^✋ .+ precisa de você em loja: aprovar uma permissão$/);
    c.openSession(100, 'sess-a', { status: 'busy' });
    c.poll();
    c.openSession(100, 'sess-a', { status: 'idle' });
    c.poll();
    const a = c.agent(id)!;
    expect(a.status).toBe('idle');
    expect(a.activity?.kind).toBe('done');
    expect(c.notices.at(-1)).toMatchObject({ level: 'success', text: `✅ ${a.name} concluiu em loja` });
  });

  it('publica os prompts antes e depois de um TodoWrite malformado no mesmo lote', () => {
    const id = bootWithSession();
    appendLines(c.transcript('sess-a'), [
      L.prompt('Prompt anterior'),
      L.assistant([L.tool('todo-malformado', 'TodoWrite', { todos: [null] })]),
      L.prompt('Prompt posterior'),
    ]);
    c.poll();
    expect(c.office.recentFeed(10).filter((f) => f.activity.kind === 'prompt').map((f) => f.activity.detail)).toEqual([
      'Arruma o total do carrinho', 'Prompt anterior', 'Prompt posterior',
    ]);
    expect(c.agent(id)!.activity?.detail).toBe('Prompt posterior');
    c.poll();
    expect(c.office.recentFeed(10).filter((f) => f.activity.detail === 'Prompt posterior')).toHaveLength(1);
  });

  it.each(['abertura', 'append'])('preserva as linhas válidas do subagente com TodoWrite malformado (%s)', (mode) => {
    bootWithSession();
    const path = c.subFile('sess-a', 'malformado', { agentType: 'Explore', description: 'Revisar tarefas' }, [L.prompt('Início', { agentId: 'malformado' })]);
    if (mode === 'append') c.poll();
    appendLines(path, [
      L.prompt('Prompt anterior', { agentId: 'malformado' }),
      L.assistant([L.tool('todo-malformado', 'TodoWrite', { todos: [null] })], { agentId: 'malformado' }),
      L.prompt('Prompt posterior', { agentId: 'malformado' }),
    ]);
    c.poll();
    expect(c.agent('sess-a:malformado')?.activity?.detail).toBe('Prompt posterior');
    expect(c.office.recentFeed(10).filter((f) => f.activity.kind === 'prompt' && f.agentId === 'sess-a:malformado').map((f) => f.activity.detail)).toEqual([
      'Início', 'Prompt anterior', 'Prompt posterior',
    ]);
  });

  it.each(['principal', 'abertura', 'append'])('registra erros de parse e publica as demais linhas do lote (%s)', (mode) => {
    const mainId = bootWithSession();
    const agentId = `erro-${mode}`;
    const id = mode === 'principal' ? mainId : `sess-a:${agentId}`;
    const path = mode === 'principal'
      ? c.transcript('sess-a')
      : c.subFile('sess-a', agentId, { agentType: 'Explore', description: 'Revisar CI' }, [L.prompt('Início', { agentId })]);
    if (mode === 'append') c.poll();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setQuiet(false);
    try {
      appendLines(path, [
        L.prompt('Prompt anterior'),
        L.assistant([L.tool('checks-malformado', 'Bash', { command: 'gh pr checks --json name,bucket' })]),
        L.result('checks-malformado', '[{"bucket":{"toString":null}}]'),
        L.assistant([L.tool('checks-outro', 'Bash', { command: 'gh pr checks --json name,bucket' })]),
        L.result('checks-outro', '[{"bucket":{"toString":null}}]'),
        L.prompt('Prompt posterior'),
      ]);
      c.poll();
      expect(c.office.recentFeed(10).filter((f) => f.agentId === id && f.activity.kind === 'prompt').map((f) => f.activity.detail).slice(-2)).toEqual([
        'Prompt anterior', 'Prompt posterior',
      ]);
      expect(c.agent(id)!.activity?.detail).toBe('Prompt posterior');
      expect(warn).toHaveBeenCalledWith(`[habblaud] Linha do transcript de ${id} ignorada: Cannot convert object to primitive value`);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      setQuiet(true);
      warn.mockRestore();
    }
  });

  it('subagente em primeiro plano: entra, trabalha e entrega ao concluir', () => {
    const mainId = bootWithSession();
    appendLines(c.transcript('sess-a'), [L.assistant([L.tool('toolu_f', 'Agent', { description: 'Mapear arquivos', subagent_type: 'Explore', prompt: 'x' })])]);
    c.subFile('sess-a', 'f1', { agentType: 'Explore', description: 'Mapear arquivos', toolUseId: 'toolu_f', spawnDepth: 1, requestShape: 'foreground' }, [
      L.prompt('Mapeie os arquivos do carrinho', { agentId: 'f1' }),
      L.assistant([L.tool('g1', 'Grep', { pattern: 'useCart' })], { agentId: 'f1' }),
    ]);
    c.poll();
    const sub = c.agent('sess-a:f1')!;
    const main = c.agent(mainId)!;
    expect(sub).toMatchObject({ kind: 'sub', parentId: mainId, role: 'Explore', title: 'Mapear arquivos', status: 'working', account: '.claude', roomId: CWD });
    expect(sub.background).toBeUndefined();
    expect(sub.name).not.toBe(main.name);
    expect(sub.activity?.text).toBe('Buscando “useCart”');
    expect(main.stats.subagents).toBe(1);

    appendLines(c.transcript('sess-a'), [L.result('toolu_f', 'achei', { toolUseResult: { status: 'completed', agentId: 'f1' } })]);
    c.poll();
    expect(c.agent('sess-a:f1')!.status).toBe('done');
    expect(c.notices.at(-1)?.text).toBe(`📦 ${sub.name} entregou “Mapear arquivos” para ${main.name}`);
    c.advance(26_000);
    c.poll();
    expect(c.agent('sess-a:f1')).toBeUndefined();
  });

  it('subagente em segundo plano: o lançamento não conclui; a notificação sim', () => {
    bootWithSession();
    appendLines(c.transcript('sess-a'), [
      L.assistant([L.tool('toolu_b', 'Agent', { description: 'Pesquisar API', subagent_type: 'general-purpose', run_in_background: true })]),
      L.result('toolu_b', 'lançado', { toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'b1' } }),
    ]);
    c.subFile('sess-a', 'b1', { agentType: 'general-purpose', description: 'Pesquisar API', toolUseId: 'toolu_b', requestShape: 'background' }, [
      L.prompt('Pesquise a API', { agentId: 'b1' }),
      L.assistant([L.tool('w1', 'WebSearch', { query: 'api pix' })], { agentId: 'b1' }),
    ]);
    c.poll();
    c.advance(2_000);
    c.poll();
    expect(c.agent('sess-a:b1')).toMatchObject({ status: 'working', background: true });
    appendLines(c.transcript('sess-a'), [L.notification('toolu_b', 'completed', 'Achei a documentação')]);
    c.poll();
    expect(c.agent('sess-a:b1')!.status).toBe('done');
  });

  // Retomado por SendMessage: o meta mantém o toolUseId do spawn (já notificado), perde o "finished" e o .jsonl volta a crescer.
  const KAREN = { agentType: 'karen', description: 'KAREN confere a R06', toolUseId: 'toolu_k', requestShape: 'background' };
  const writeMeta = (jsonl: string, meta: Record<string, unknown>) => writeFileSync(jsonl.replace(/\.jsonl$/, '.meta.json'), JSON.stringify(meta));
  const resumeLines = [
    L.assistant([L.tool('toolu_s', 'SendMessage', { to: 'k1', message: 'Confira a R07' })]),
    L.result('toolu_s', 'ok', { toolUseResult: { success: true, resumedAgentId: 'k1' } }),
  ];

  it('subagente retomado por SendMessage volta a trabalhar e sai de novo ao concluir', () => {
    bootWithSession();
    appendLines(c.transcript('sess-a'), [
      L.assistant([L.tool('toolu_k', 'Agent', { description: 'KAREN confere a R06', subagent_type: 'karen', run_in_background: true })]),
      L.result('toolu_k', 'lançado', { toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'k1' } }),
    ]);
    const path = c.subFile('sess-a', 'k1', KAREN, [L.prompt('Confira a R06', { agentId: 'k1' }), L.assistant([L.tool('r1', 'Read', { file_path: '/p/R06.pdf' })], { agentId: 'k1' })]);
    c.poll();
    expect(c.agent('sess-a:k1')).toMatchObject({ kind: 'sub', status: 'working' });
    // Primeira execução termina: meta "finished" + notificação do spawn.
    appendLines(path, [L.assistant([L.text('R06 reprovada.')], { agentId: 'k1', stop: 'end_turn' })]);
    writeMeta(path, { ...KAREN, finished: true });
    appendLines(c.transcript('sess-a'), [L.notification('toolu_k', 'completed', 'Agent "KAREN confere a R06" finished')]);
    c.poll();
    expect(c.agent('sess-a:k1')!.status).toBe('done');
    c.advance(26_000);
    c.poll();
    expect(c.agent('sess-a:k1')).toBeUndefined();
    // Retomada: o arquivo cresce e o meta perde o "finished".
    appendLines(c.transcript('sess-a'), resumeLines);
    writeMeta(path, KAREN);
    appendLines(path, [L.prompt('Confira a R07', { agentId: 'k1' }), L.assistant([L.tool('r2', 'Read', { file_path: '/p/R07.pdf' })], { agentId: 'k1' })]);
    c.poll(); // descarta o tracker da execução anterior
    c.poll();
    expect(c.agent('sess-a:k1')).toMatchObject({ kind: 'sub', status: 'working', role: 'karen' });
    expect(c.agent('sess-a:k1')!.activity?.text).toBe('Lendo R07.pdf');
    // Conclui de novo (a notificação agora traz o toolUseId do SendMessage): sai da sala como antes.
    appendLines(path, [L.assistant([L.text('R07 aprovada.')], { agentId: 'k1', stop: 'end_turn' })]);
    writeMeta(path, { ...KAREN, finished: true });
    appendLines(c.transcript('sess-a'), [L.notification('toolu_s', 'completed', 'Agent "KAREN confere a R06" finished')]);
    c.poll();
    expect(c.agent('sess-a:k1')!.status).toBe('done');
    c.advance(26_000);
    c.poll();
    expect(c.agent('sess-a:k1')).toBeUndefined();
  });

  it('boot com um subagente retomado já em andamento: entra assim que volta a escrever', () => {
    writeLines(c.transcript('sess-k'), [
      L.prompt('Confira a planta'),
      L.assistant([L.tool('toolu_k', 'Agent', { description: 'KAREN confere a R06', subagent_type: 'karen', run_in_background: true })]),
      L.result('toolu_k', 'lançado', { toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'k1' } }),
      L.notification('toolu_k', 'completed', 'Agent "KAREN confere a R06" finished'),
      ...resumeLines,
    ]);
    const path = c.subFile('sess-k', 'k1', KAREN, [
      L.prompt('Confira a R06', { agentId: 'k1' }),
      L.assistant([L.text('R06 reprovada.')], { agentId: 'k1', stop: 'end_turn' }),
      L.prompt('Confira a R07', { agentId: 'k1' }),
    ]);
    c.openSession(300, 'sess-k');
    c.watcher.boot();
    appendLines(path, [L.assistant([L.tool('r2', 'Read', { file_path: '/p/R07.pdf' })], { agentId: 'k1' })]);
    c.poll();
    expect(c.agent('sess-k:k1')).toMatchObject({ kind: 'sub', status: 'working', title: 'KAREN confere a R06' });
  });

  it('fork em segundo plano: entra e trabalha (a cópia da chamada do pai não o conclui); a notificação conclui', () => {
    const mainId = bootWithSession();
    appendLines(c.transcript('sess-a'), [
      L.assistant([L.tool('toolu_fk', 'Agent', { description: 'Arte nova', subagent_type: 'fork', run_in_background: true })]),
      L.result('toolu_fk', 'lançado', { toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'fk1' } }),
    ]);
    c.subFile('sess-a', 'fk1', { agentType: 'fork', isFork: true, description: 'Arte nova', toolUseId: 'toolu_fk', spawnDepth: 1, requestShape: 'background' }, [
      ...L.forkStart('fk1', 'toolu_fk', 'Desenhe as poses', { agentId: 'fk1' }),
      L.assistant([L.tool('r1', 'Read', { file_path: `${CWD}/src/art.ts` })], { agentId: 'fk1' }),
    ]);
    c.poll();
    c.advance(2_000);
    c.poll();
    expect(c.agent('sess-a:fk1')).toMatchObject({ kind: 'sub', parentId: mainId, role: 'fork', title: 'Arte nova', status: 'working', background: true });
    expect(c.agent('sess-a:fk1')!.activity?.text).toBe('Lendo art.ts');
    expect(c.agent(mainId)!.stats.subagents).toBe(1);
    appendLines(c.transcript('sess-a'), [L.notification('toolu_fk', 'completed', 'Poses prontas')]);
    c.poll();
    expect(c.agent('sess-a:fk1')!.status).toBe('done');
  });

  it('fork com transcript grande (lido pelo fim): o começo herdado também não o conclui', () => {
    c.watcher.stop();
    c.tmp.cleanup();
    c = setup({ tailBytes: 600 });
    bootWithSession();
    appendLines(c.transcript('sess-a'), [
      L.assistant([L.tool('toolu_fg', 'Agent', { description: 'Arte grande', subagent_type: 'fork', run_in_background: true })]),
      L.result('toolu_fg', 'lançado', { toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'fk2' } }),
    ]);
    const work = Array.from({ length: 12 }, (_, i) => L.assistant([L.tool(`g${i}`, 'Grep', { pattern: `padrao${i}` })], { agentId: 'fk2' }));
    c.subFile('sess-a', 'fk2', { agentType: 'fork', description: 'Arte grande', toolUseId: 'toolu_fg', requestShape: 'background' }, [
      ...L.forkStart('fk2', 'toolu_fg', 'Desenhe tudo', { agentId: 'fk2' }),
      ...work,
    ]);
    c.poll();
    c.advance(2_000);
    c.poll();
    expect(c.agent('sess-a:fk2')).toMatchObject({ status: 'working' });
  });

  const TEAMMATE_META = { agentType: 'impl', description: 'Membro impl da equipe', requestShape: 'background', taskKind: 'in_process_teammate' };

  function spawnTeammate(agentId = 'tm1') {
    appendLines(c.transcript('sess-a'), [
      L.assistant([L.tool(`toolu_${agentId}`, 'Agent', { description: 'Membro impl da equipe', subagent_type: 'impl', name: 'impl' })]),
      L.result(`toolu_${agentId}`, 'Spawned successfully.', { toolUseResult: { status: 'teammate_spawned', agentId, name: 'impl', tmux_session_name: 'in-process' } }),
    ]);
    return c.subFile('sess-a', agentId, TEAMMATE_META, [
      L.prompt('Responda pronto', { agentId }),
      L.assistant([L.text('impl pronto')], { agentId, stop: 'end_turn' }),
    ]);
  }

  it('membro de equipe: fica ocioso no escritório entre as tarefas e volta ao trabalho com nova mensagem', () => {
    bootWithSession();
    const path = spawnTeammate();
    c.poll();
    expect(c.agent('sess-a:tm1')).toMatchObject({ status: 'working', background: true });
    c.advance(6_000);
    c.poll();
    expect(c.agent('sess-a:tm1')!.status).toBe('idle');
    // Ocioso não é entregue nem sai do escritório.
    c.advance(10 * 60_000);
    c.poll();
    expect(c.agent('sess-a:tm1')!.status).toBe('idle');
    expect(c.notices.some((n) => n.text.startsWith('📦'))).toBe(false);
    // O aviso de ocioso do membro chega ao líder como mensagem: não o tira do escritório.
    appendLines(c.transcript('sess-a'), [
      L.prompt('Another Claude session sent a message: <teammate-message teammate_id="impl" color="cyan"> {"type":"idle_notification","from":"impl","idleReason":"available"} </teammate-message>'),
    ]);
    appendLines(path, [
      L.prompt('Nova tarefa', { agentId: 'tm1' }),
      L.assistant([L.tool('r1', 'Read', { file_path: `${CWD}/src/a.ts` })], { agentId: 'tm1' }),
    ]);
    c.poll();
    expect(c.agent('sess-a:tm1')).toMatchObject({ status: 'working' });
    appendLines(path, [L.assistant([L.text('feito')], { agentId: 'tm1', stop: 'end_turn' })]);
    c.advance(6_000);
    c.poll();
    expect(c.agent('sess-a:tm1')!.status).toBe('idle');
  });

  it('membro de equipe: aprovar o shutdown encerra (entrega e sai); fechar a sessão também o leva', () => {
    bootWithSession();
    const path = spawnTeammate();
    spawnTeammate('tm2');
    c.poll();
    c.advance(6_000);
    c.poll();
    appendLines(path, [
      L.prompt('{"type":"shutdown_request","request_id":"req-1"}', { agentId: 'tm1' }),
      L.assistant([L.tool('sd1', 'SendMessage', { to: 'team-lead', message: { type: 'shutdown_response', request_id: 'req-1', approve: true } })], { agentId: 'tm1', stop: 'tool_use' }),
    ]);
    c.poll();
    expect(c.agent('sess-a:tm1')!.status).toBe('done');
    expect(c.agent('sess-a:tm2')!.status).toBe('idle');
    // O resultado do SendMessage gravado depois do shutdown não o traz de volta.
    c.advance(5_000);
    appendLines(path, [L.result('sd1', 'Shutdown approved', { agentId: 'tm1' })]);
    c.poll();
    expect(c.agent('sess-a:tm1')!.status).toBe('done');
    c.advance(30_000);
    c.poll();
    expect(c.agent('sess-a:tm1')).toBeUndefined();
    c.closeSession(100);
    c.poll();
    c.advance(2_000);
    c.poll();
    expect(c.agent('sess-a:tm2')!.status).toBe('done');
  });

  it('membro de equipe: dispensado pelo líder com TaskStop (pelo nome) entrega e sai; os outros continuam', () => {
    bootWithSession();
    appendLines(c.transcript('sess-a'), [
      L.assistant([L.tool('toolu_r', 'Agent', { description: 'Nomes dos nós', subagent_type: 'redator', name: 'redator' })]),
      L.result('toolu_r', 'Spawned successfully.', {
        toolUseResult: { status: 'teammate_spawned', agentId: 'tmr', agent_id: 'tmr', name: 'redator', teammate_id: 'redator@session-a', tmux_session_name: 'in-process' },
      }),
    ]);
    c.subFile('sess-a', 'tmr', { ...TEAMMATE_META, agentType: 'redator', name: 'redator' }, [
      L.assistant([L.text('redator pronto')], { agentId: 'tmr', stop: 'end_turn' }),
    ]);
    spawnTeammate('tm2');
    c.poll();
    c.advance(6_000);
    c.poll();
    expect(c.agent('sess-a:tmr')!.status).toBe('idle');
    // Formato real do Claude Code: task_id = nome do membro; o resultado traz o id interno da tarefa.
    appendLines(c.transcript('sess-a'), [
      L.assistant([L.tool('stop1', 'TaskStop', { task_id: 'redator' })], { stop: 'tool_use' }),
      L.result('stop1', 'Successfully stopped task: tr7j8vsnf (Nomes dos nós)', {
        toolUseResult: { message: 'Successfully stopped task: tr7j8vsnf (Nomes dos nós)', task_id: 'tr7j8vsnf', task_type: 'in_process_teammate', command: 'Nomes dos nós' },
      }),
    ]);
    c.poll();
    expect(c.agent('sess-a:tmr')!.status).toBe('done');
    expect(c.agent('sess-a:tm2')!.status).toBe('idle');
    c.advance(30_000);
    c.poll();
    expect(c.agent('sess-a:tmr')).toBeUndefined();
    expect(c.agent('sess-a:tm2')!.status).toBe('idle');
  });

  it('membro de equipe: TaskStop com o teammate_id (nome@equipe) também dispensa', () => {
    bootWithSession();
    spawnTeammate();
    c.poll();
    appendLines(c.transcript('sess-a'), [
      L.assistant([L.tool('stop2', 'TaskStop', { task_id: 'impl@session-a' })], { stop: 'tool_use' }),
      L.result('stop2', 'Successfully stopped task: tx1 (Membro impl da equipe)', {
        toolUseResult: { task_id: 'tx1', task_type: 'in_process_teammate', command: 'Membro impl da equipe' },
      }),
    ]);
    c.poll();
    expect(c.agent('sess-a:tm1')!.status).toBe('done');
  });

  it('subagente comum: shutdown_response aprovado não o encerra (vale só para membro de equipe)', () => {
    bootWithSession();
    const path = c.subFile('sess-a', 'cm1', { agentType: 'Plan', description: 'Planejar', toolUseId: 'toolu_cm1' }, [
      L.prompt('Planeje', { agentId: 'cm1' }),
      L.assistant([L.tool('sd9', 'SendMessage', { to: 'team-lead', message: { type: 'shutdown_response', request_id: 'r', approve: true } })], { agentId: 'cm1', stop: 'tool_use' }),
    ]);
    c.poll();
    expect(c.agent('sess-a:cm1')!.status).toBe('working');
    appendLines(path, [L.result('sd9', 'ok', { agentId: 'cm1' })]);
    c.poll();
    expect(c.agent('sess-a:cm1')!.status).toBe('working');
  });

  it('membro de equipe: shutdown recusado não encerra', () => {
    bootWithSession();
    const path = spawnTeammate();
    c.poll();
    appendLines(path, [
      L.assistant([L.tool('sd1', 'SendMessage', { to: 'team-lead', message: '{"type":"shutdown_response","request_id":"r","approve":false}' })], { agentId: 'tm1', stop: 'tool_use' }),
      L.result('sd1', 'ok', { agentId: 'tm1' }),
      L.assistant([L.text('sigo aqui')], { agentId: 'tm1', stop: 'end_turn' }),
    ]);
    c.poll();
    c.advance(6_000);
    c.poll();
    expect(c.agent('sess-a:tm1')!.status).toBe('idle');
  });

  it('membro de equipe no boot: o ocioso do processo atual entra como ocioso; o de um processo anterior fica de fora', () => {
    writeLines(c.transcript('sess-t'), [L.prompt('oi')]);
    const quiet = (path: string, ms: number) => {
      const t = (c.now() - ms) / 1000;
      utimesSync(path, t, t);
    };
    const meta = { ...TEAMMATE_META };
    // Processo começou há 60 s (openSession): ocioso há 30 s = deste processo.
    const live = c.subFile('sess-t', 'vivo', meta, [L.assistant([L.text('pronto')], { agentId: 'vivo', at: c.now() - 30_000, stop: 'end_turn' })]);
    quiet(live, 30_000);
    // Escrito há 10 min: membro de um processo anterior (sessão retomada), já morto.
    const dead = c.subFile('sess-t', 'morto', meta, [L.assistant([L.text('pronto')], { agentId: 'morto', at: c.now() - 600_000, stop: 'end_turn' })]);
    quiet(dead, 600_000);
    c.openSession(600, 'sess-t');
    c.watcher.boot();
    const subs = c.agents().filter((a) => a.kind === 'sub');
    expect(subs.map((s) => [s.id, s.status])).toEqual([['sess-t:vivo', 'idle']]);
  });

  it('membro de equipe no boot, registro sem o início do processo: o já quieto fica de fora; o recém-escrito entra', () => {
    writeLines(c.transcript('sess-t'), [L.prompt('oi')]);
    const meta = { ...TEAMMATE_META };
    const quiet = c.subFile('sess-t', 'quieto', meta, [L.assistant([L.text('pronto')], { agentId: 'quieto', at: c.now() - 30_000, stop: 'end_turn' })]);
    const t = (c.now() - 30_000) / 1000;
    utimesSync(quiet, t, t);
    c.subFile('sess-t', 'recente', meta, [L.assistant([L.tool('r1', 'Read', { file_path: `${CWD}/a.ts` })], { agentId: 'recente' })]);
    c.openSession(601, 'sess-t', { startedAt: undefined });
    c.watcher.boot();
    const subs = c.agents().filter((a) => a.kind === 'sub');
    expect(subs.map((s) => s.id)).toEqual(['sess-t:recente']);
  });

  it('subagente conclui por end_turn + 5 s de silêncio', () => {
    bootWithSession();
    c.subFile('sess-a', 'e1', { agentType: 'Plan', description: 'Planejar', toolUseId: 'toolu_x' }, [
      L.prompt('Planeje', { agentId: 'e1' }),
      L.assistant([L.text('Plano pronto.')], { agentId: 'e1', stop: 'end_turn' }),
    ]);
    c.poll();
    expect(c.agent('sess-a:e1')!.status).toBe('working');
    c.advance(6_000);
    c.poll();
    expect(c.agent('sess-a:e1')!.status).toBe('done');
  });

  it('agentes de workflow: entram pela pasta workflows/ e saem com a notificação do workflow', () => {
    bootWithSession();
    appendLines(c.transcript('sess-a'), [
      L.assistant([L.tool('toolu_wf', 'Workflow', { scriptPath: '/x.js' })]),
      L.result('toolu_wf', 'ok', { toolUseResult: { status: 'async_launched', taskId: 'wt1', runId: 'wf_1' } }),
    ]);
    for (const [agentId, label] of [
      ['w1', 'backend'],
      ['w2', 'ui'],
    ]) {
      c.subFile('sess-a', agentId, { agentType: 'workflow-subagent', description: label, workflowPhase: 'Construção', spawnDepth: 1, requestShape: 'foreground' }, [
        L.prompt('Tarefa', { agentId }),
      ], 'wf_1');
    }
    c.poll();
    const subs = c.agents().filter((a) => a.kind === 'sub');
    expect(subs.map((s) => [s.role, s.title, s.status])).toEqual([
      ['Workflow', 'backend', 'working'],
      ['Workflow', 'ui', 'working'],
    ]);
    expect(c.agent('.claude:100')!.stats.subagents).toBe(2);
    // O journal do workflow registra o resultado de cada agente.
    writeLines(join(c.dir, 'projects', encodeCwd(CWD), 'sess-a', 'subagents', 'workflows', 'wf_1', 'journal.jsonl'), [
      JSON.stringify({ type: 'started', agentId: 'w1', label: 'backend' }),
      JSON.stringify({ type: 'result', agentId: 'w1', result: {} }),
    ]);
    c.poll();
    expect(c.agent('sess-a:w1')!.status).toBe('done');
    expect(c.agent('sess-a:w2')!.status).toBe('working');
    appendLines(c.transcript('sess-a'), [L.notification('toolu_wf', 'completed', 'Workflow concluído')]);
    c.poll();
    expect(c.agents().filter((a) => a.kind === 'sub').map((s) => s.status)).toEqual(['done', 'done']);
  });

  it('no boot só entram subagentes escritos nos últimos 90 s e não concluídos', () => {
    writeLines(c.transcript('sess-b'), [L.prompt('oi')]);
    const old = c.subFile('sess-b', 'old', { agentType: 'Explore', toolUseId: 't-old' }, [L.prompt('antigo', { agentId: 'old' })]);
    const past = (c.now() - 10 * 60_000) / 1000;
    utimesSync(old, past, past);
    c.subFile('sess-b', 'new', { agentType: 'Explore', toolUseId: 't-new' }, [L.prompt('novo', { agentId: 'new' })]);
    c.openSession(200, 'sess-b');
    c.watcher.boot();
    const subs = c.agents().filter((a) => a.kind === 'sub');
    expect(subs.map((s) => s.id)).toEqual(['sess-b:new']);
    // O antigo só volta se for escrito de novo.
    appendLines(old, [L.assistant([L.tool('z', 'Read', { file_path: '/a/b.ts' })], { agentId: 'old' })]);
    c.poll();
    expect(c.agent('sess-b:old')?.status).toBe('working');
  });

  it('no boot (reinício do servidor) volta quem está no meio de um comando longo, mesmo quieto há minutos', () => {
    writeLines(c.transcript('sess-r'), [L.prompt('oi')]);
    const quiet = (path: string, ms: number) => {
      const t = (c.now() - ms) / 1000;
      utimesSync(path, t, t);
    };
    // Bash aberto há 3 min (sem resultado ainda): continua trabalhando.
    const busy = c.subFile('sess-r', 'busy', { agentType: 'Explore', toolUseId: 't-busy' }, [
      L.prompt('roda a bateria', { agentId: 'busy', at: c.now() - 200_000 }),
      L.assistant([L.tool('b1', 'Bash', { command: 'npm test' })], { agentId: 'busy', at: c.now() - 180_000, stop: 'tool_use' }),
    ]);
    quiet(busy, 180_000);
    // Terminou há 3 min: fica de fora.
    const ended = c.subFile('sess-r', 'ended', { agentType: 'Explore', toolUseId: 't-ended' }, [
      L.assistant([L.text('pronto')], { agentId: 'ended', at: c.now() - 180_000, stop: 'end_turn' }),
    ]);
    quiet(ended, 180_000);
    // Ferramenta pendente há 12 min: passou do limite, fica de fora.
    const stuck = c.subFile('sess-r', 'stuck', { agentType: 'Explore', toolUseId: 't-stuck' }, [
      L.assistant([L.tool('s1', 'Bash', { command: 'sleep 999' })], { agentId: 'stuck', at: c.now() - 720_000, stop: 'tool_use' }),
    ]);
    quiet(stuck, 720_000);
    // Workflow: journal diz que começou e não terminou (sem ferramenta pendente, quieto há 100 s).
    const wf = c.subFile('sess-r', 'wf1', { agentType: 'workflow-subagent' }, [L.prompt('tarefa', { agentId: 'wf1', at: c.now() - 100_000 })], 'run-1');
    writeFileSync(join(wf, '..', 'journal.jsonl'), `${JSON.stringify({ type: 'started', agentId: 'wf1', label: 'Revisor' })}\n`);
    quiet(wf, 100_000);
    c.openSession(400, 'sess-r');
    c.watcher.boot();
    const subs = c.agents().filter((a) => a.kind === 'sub');
    expect(subs.map((s) => s.id).sort()).toEqual(['sess-r:busy', 'sess-r:wf1']);
    expect(c.agent('sess-r:busy')).toMatchObject({ status: 'working', activity: { kind: 'test' } });
  });

  it('pergunta que já chega respondida vira "Recebeu a sua resposta"; aberta continua pergunta', () => {
    const id = bootWithSession(500, 'sess-q');
    const q = { questions: [{ question: 'Qual banco usar?', options: [] }] };
    appendLines(c.transcript('sess-q'), [
      L.assistant([L.tool('q1', 'AskUserQuestion', q)], { at: c.now() - 2_000, stop: 'tool_use' }),
      L.result('q1', 'Postgres', { at: c.now() - 1_000 }),
    ]);
    c.poll();
    expect(c.agent(id)!.activity).toMatchObject({ kind: 'ask', text: 'Recebeu a sua resposta', detail: 'Qual banco usar?' });
    appendLines(c.transcript('sess-q'), [L.assistant([L.tool('q2', 'AskUserQuestion', q)], { stop: 'tool_use' })]);
    c.poll();
    expect(c.agent(id)!.activity).toMatchObject({ kind: 'ask', text: 'Fazendo uma pergunta a você' });
  });

  it('sessão fechada: principal vai embora (offline), subagentes saem junto, sala some', () => {
    const id = bootWithSession();
    c.subFile('sess-a', 's1', { agentType: 'Explore', toolUseId: 't1' }, [L.prompt('x', { agentId: 's1' })]);
    c.poll();
    c.closeSession(100);
    c.poll();
    // Um sumiço instantâneo do registro não fecha a sessão...
    expect(c.agent(id)!.status).toBe('working');
    c.advance(2_000);
    c.poll();
    // ...mas um sumiço que persiste, sim.
    expect(c.agent(id)!.status).toBe('offline');
    expect(c.agent('sess-a:s1')!.status).toBe('done');
    expect(c.notices.at(-1)?.text).toMatch(/^🚪 .+ encerrou a sessão$/);
    c.advance(21_000);
    c.poll();
    const snap = c.office.commit().snapshot;
    expect(snap.agents).toEqual([]);
    expect(snap.rooms).toEqual([]);
  });

  it('PID morto com o arquivo ainda lá = sessão encerrada', () => {
    const id = bootWithSession();
    c.closeSession(100);
    writeFileSync(join(c.dir, 'sessions', '100.json'), JSON.stringify({ pid: 100, sessionId: 'sess-a', cwd: CWD, status: 'idle' }));
    c.poll();
    c.advance(2_000);
    c.poll();
    expect(c.agent(id)!.status).toBe('offline');
  });

  it('pergunta de fim de turno chega ao snapshot e sai no prompt seguinte', () => {
    const id = bootWithSession();
    appendLines(c.transcript('sess-a'), [
      L.assistant([
        L.tool('w1', 'mcp__ccd_turn__wrap_up', {
          recap: 'Publiquei a 2.96.0.',
          ask: 'Ligo a fase pela tela?',
          actions: [{ label: 'Liga você', message: 'Pode ligar a fase.' }, { action: 'commit', label: 'Commita' }],
          blocked: true,
        }),
      ]),
      L.assistant([L.text('Está no ar.')], { stop: 'end_turn' }),
    ]);
    c.poll();
    expect(c.agent(id)!.reply).toMatchObject({
      id: 'w1',
      ask: 'Ligo a fase pela tela?',
      recap: 'Publiquei a 2.96.0.',
      options: [{ label: 'Liga você', message: 'Pode ligar a fase.' }, { label: 'Commita', appAction: 'commit' }],
      blocked: true,
    });

    appendLines(c.transcript('sess-a'), [L.prompt('Pode ligar a fase.')]);
    c.poll();
    expect(c.agent(id)!.reply).toBeUndefined();
  });

  it('/clear: mesmo processo, sessão nova — mesmo personagem, tarefas zeradas', () => {
    writeLines(c.transcript('sess-a'), [L.assistant([L.tool('t', 'TodoWrite', { todos: [{ content: 'A', status: 'pending' }] })])]);
    c.openSession(100, 'sess-a');
    c.watcher.boot();
    const before = c.agent('.claude:100')!;
    expect(before.tasks).toHaveLength(1);
    writeLines(c.transcript('sess-c'), [L.prompt('Começando de novo')]);
    c.openSession(100, 'sess-c');
    c.poll();
    const after = c.agent('.claude:100')!;
    expect(after).toMatchObject({ name: before.name, sessionId: 'sess-c', tasks: [] });
    expect(after.recent.map((r) => r.kind)).toContain('compact');
    expect(after.activity?.kind).toBe('prompt');
  });

  it('sessão nova depois do boot gera aviso de chegada e de sala nova', () => {
    c.watcher.boot();
    writeLines(c.transcript('sess-n'), [L.prompt('Olá')]);
    c.openSession(300, 'sess-n', { agent: 'frinus' });
    c.poll();
    const a = c.agent('.claude:300')!;
    expect(a.role).toBe('Agente frinus');
    const texts = c.notices.map((n) => n.text);
    expect(texts).toContain('🏗️ Nova sala: loja');
    expect(texts).toContain(`👋 ${a.name} chegou em loja (Claude Code)`);
  });
});

describe('ClaudeWatcher com transcript maior que a janela do boot', () => {
  it('a linha do tempo longa recebe as atividades do começo do arquivo (sem ir para o feed)', async () => {
    const c = setup({ tailBytes: 1_500 });
    try {
      const t0 = c.now() - 600_000;
      const lines = Array.from({ length: 30 }, (_, i) => L.assistant([L.tool(`r${i}`, 'Read', { file_path: `${CWD}/src/arquivo${i}.ts` })], { at: t0 + i * 1_000 }));
      writeLines(c.transcript('sess-h'), lines);
      c.openSession(600, 'sess-h');
      c.watcher.boot();
      const before = c.office.detail('.claude:600')!.history.length;
      expect(before).toBeLessThan(30);
      await c.watcher.idle();
      const history = c.office.detail('.claude:600')!.history;
      expect(history).toHaveLength(30);
      expect(history.map((a) => a.text)).toEqual(Array.from({ length: 30 }, (_, i) => `Lendo arquivo${i}.ts`));
      expect(c.office.recentFeed(100).filter((f) => f.agentId === '.claude:600')).toHaveLength(before);
    } finally {
      c.watcher.stop();
      c.tmp.cleanup();
    }
  });
});

describe('ClaudeWatcher — esperando o shell', () => {
  let c: Ctx;
  beforeEach(() => {
    c = setup();
  });
  afterEach(() => {
    c.watcher.stop();
    c.tmp.cleanup();
  });

  const SUITE = { command: 'vendor/bin/phpunit --group cms', description: 'Rodar a suíte completa', run_in_background: true };

  /** Turno que deixa um Bash em segundo plano rodando e termina. */
  function backgroundTurn(at: number, id = 'toolu_bg', taskId = 'bo0ov3q3l', input: Record<string, unknown> = SUITE): string[] {
    return [
      L.prompt('Roda a suíte inteira', { at: at - 2_000 }),
      L.assistant([L.tool(id, 'Bash', input)], { at, stop: 'tool_use' }),
      L.bgLaunched(id, taskId, { at: at + 500 }),
      L.assistant([L.text('Deixei a suíte rodando; aviso quando terminar.')], { at: at + 1_000, stop: 'end_turn' }),
      L.system('turn_duration', { durationMs: 3_000 }, { at: at + 1_100 }),
    ];
  }

  it('registro "shell": fica esperando com o job, balão e aviso; a fila encerra com ShellDone e a entrega não tira o ShellDone do balão', () => {
    const t0 = c.now();
    writeLines(c.transcript('sess-s'), backgroundTurn(t0 - 10_000));
    c.openSession(700, 'sess-s', { status: 'busy' });
    c.watcher.boot();
    const id = '.claude:700';
    expect(c.agent(id)!.shells).toEqual([
      { id: 'bo0ov3q3l', label: 'Rodar a suíte completa', command: 'vendor/bin/phpunit --group cms', startedAt: t0 - 9_500, background: true, kind: 'shell' },
    ]);

    c.openSession(700, 'sess-s', { status: 'shell' });
    c.poll();
    let a = c.agent(id)!;
    expect(a.status).toBe('shell');
    expect(a.activity).toMatchObject({ kind: 'wait', icon: '⏳', text: 'Esperando o shell: Rodar a suíte completa', tool: 'ShellWait' });
    expect(c.notices.map((n) => n.text)).toEqual([`⏳ ${a.name} está esperando o shell em loja: Rodar a suíte completa`]);
    expect(c.office.recentFeed(1)[0].activity.tool).toBe('ShellWait');

    // Passa o tempo; nada muda (sem novos avisos, sem novo balão).
    c.advance(60_000);
    c.poll();
    expect(c.notices).toHaveLength(1);

    // O shell termina: a fila grava a notificação; o agente acorda e recebe a mensagem.
    appendLines(c.transcript('sess-s'), [
      L.shellNotification('queue', { taskId: 'bo0ov3q3l', toolUseId: 'toolu_bg', status: 'completed', summary: 'Background command "Rodar a suíte completa" completed (exit code 0)' }, { at: c.now() }),
      L.shellNotification('message', { taskId: 'bo0ov3q3l', toolUseId: 'toolu_bg', status: 'completed' }, { at: c.now() + 10 }),
    ]);
    c.openSession(700, 'sess-s', { status: 'busy' });
    c.poll();
    a = c.agent(id)!;
    expect(a.status).toBe('working');
    expect(a.shells).toBeUndefined();
    expect(a.activity).toMatchObject({ tool: 'ShellDone', icon: '✅', text: 'Shell terminou: Rodar a suíte comp… (1min 10s)', durationMs: 69_500 });
    expect(a.activity!.error).toBeUndefined();
    expect(c.notices.at(-1)).toMatchObject({ level: 'success', text: `✅ ${a.name}: shell terminou em loja — Rodar a suíte completa` });
    expect(c.office.recentFeed(2).map((f) => f.activity.text)).toEqual(['Shell terminou: Rodar a suíte comp… (1min 10s)', 'Recebeu resultado em segundo plano']);
    // Nenhum "concluiu" no caminho: o fim do turno virou espera pelo shell.
    expect(c.notices.some((n) => n.text.includes('concluiu'))).toBe(false);
  });

  it('shell em segundo plano há mais de 10 min (servidor de dev): o agente fica ocioso, o shell continua listado', () => {
    const t0 = c.now();
    writeLines(c.transcript('sess-l'), backgroundTurn(t0 - 10_000));
    c.openSession(705, 'sess-l', { status: 'shell' });
    c.watcher.boot();
    const id = '.claude:705';
    expect(c.agent(id)!.status).toBe('shell');
    c.advance(10 * 60_000);
    c.poll();
    const a = c.agent(id)!;
    expect(a.status).toBe('idle');
    expect(a.shells).toHaveLength(1);
  });

  it('servidor de dev em segundo plano: ocioso desde o início, sem aviso de espera', () => {
    writeLines(c.transcript('sess-d'), backgroundTurn(c.now() - 10_000, 'toolu_d', 'bdev1', { command: 'pnpm dev', description: 'Sobe o servidor de dev', run_in_background: true }));
    c.openSession(706, 'sess-d', { status: 'shell' });
    c.watcher.boot();
    c.poll();
    const a = c.agent('.claude:706')!;
    expect(a.status).toBe('idle');
    expect(a.shells).toHaveLength(1);
    expect(c.notices.some((n) => n.text.includes('esperando o shell'))).toBe(false);
  });

  it('boot em "shell": balão sem aviso; só a mensagem (sem fila) encerra; falha => error e aviso de alerta amarelo', () => {
    const t0 = c.now();
    writeLines(c.transcript('sess-f'), backgroundTurn(t0 - 30_000, 'toolu_m', 'bmig1', { command: 'php artisan migrate', description: 'Migração do banco', run_in_background: true }));
    c.openSession(710, 'sess-f', { status: 'shell' });
    c.watcher.boot();
    c.notices.push(...c.office.commit().notices);
    const id = '.claude:710';
    expect(c.agent(id)).toMatchObject({ status: 'shell', activity: { text: 'Esperando o shell: Migração do banco' } });
    expect(c.notices).toEqual([]);
    appendLines(c.transcript('sess-f'), [
      L.shellNotification('message', { taskId: 'bmig1', status: 'failed', summary: 'Background command "Migração do banco" failed with exit code 1' }, { at: c.now() }),
    ]);
    c.openSession(710, 'sess-f', { status: 'busy' });
    c.poll();
    const a = c.agent(id)!;
    expect(a.activity).toMatchObject({ tool: 'ShellDone', icon: '❌', text: 'Shell falhou: Migração do banco', error: true });
    expect(a.activity!.detail).toBe('Código de saída 1 — php artisan migrate');
    expect(c.notices.at(-1)).toMatchObject({ level: 'warn', text: `❌ ${a.name}: shell falhou em loja — Migração do banco` });
  });

  it('CLI antiga: registro "idle" + Bash em segundo plano sem notificação = shell; KillShell encerra como interrompido (sem aviso)', () => {
    const t0 = c.now();
    writeLines(c.transcript('sess-o'), backgroundTurn(t0 - 5_000, 'toolu_o', 'bold1'));
    c.openSession(720, 'sess-o', { status: 'idle' });
    c.watcher.boot();
    const id = '.claude:720';
    expect(c.agent(id)).toMatchObject({ status: 'shell', activity: { tool: 'ShellWait' } });
    appendLines(c.transcript('sess-o'), [
      L.prompt('Para esse teste', { at: c.now() }),
      L.assistant([L.tool('k1', 'KillShell', { shell_id: 'bold1' })], { at: c.now() + 1_000 }),
      L.result('k1', 'Shell bold1 killed', { at: c.now() + 1_200 }),
    ]);
    c.poll();
    const a = c.agent(id)!;
    expect(a.status).toBe('idle');
    expect(a.shells).toBeUndefined();
    expect(a.recent.find((x) => x.tool === 'ShellDone')).toMatchObject({ icon: '🛑', text: 'Shell interrompido: Rodar a suíte completa', error: true });
    expect(c.notices.filter((n) => n.text.includes('shell'))).toEqual([]);
  });

  it('versão que grava "shell": "idle" é a palavra final (sem fallback) e, depois de 30 s, limpa o job que perdeu o término', () => {
    const t0 = c.now();
    writeLines(c.transcript('sess-v'), backgroundTurn(t0 - 5_000, 'toolu_v', 'bperdido'));
    c.openSession(725, 'sess-v', { status: 'idle', version: '2.1.292' });
    c.watcher.boot();
    const id = '.claude:725';
    expect(c.agent(id)!.status).toBe('idle');
    expect(c.agent(id)!.shells).toHaveLength(1);
    c.advance(31_000);
    c.poll();
    expect(c.agent(id)!.shells).toBeUndefined();
    expect(c.agent(id)!.recent.some((x) => x.tool === 'ShellDone')).toBe(false);
  });

  it('aprende a versão: uma sessão mais antiga gravando "shell" passa a valer como referência', () => {
    const t0 = c.now();
    writeLines(c.transcript('sess-w1'), backgroundTurn(t0 - 5_000, 'w1', 'bw1'));
    writeLines(c.transcript('sess-w2'), backgroundTurn(t0 - 5_000, 'w2', 'bw2'));
    c.openSession(726, 'sess-w1', { status: 'shell', version: '2.1.250' });
    c.openSession(727, 'sess-w2', { status: 'idle', version: '2.1.260' });
    c.watcher.boot();
    expect(c.agent('.claude:726')!.status).toBe('shell');
    // 2.1.260 >= 2.1.250 (que grava "shell"): "idle" sem fallback.
    expect(c.agent('.claude:727')!.status).toBe('idle');
  });

  it('o fallback ignora shell antigo (> 12 h) e shell de antes do processo atual (sessão retomada)', () => {
    const t0 = c.now();
    writeLines(c.transcript('sess-r'), [...backgroundTurn(t0 - 13 * 3_600_000, 'velho', 'bvelho'), ...backgroundTurn(t0 - 120_000, 'anterior', 'bant')]);
    // O processo começou há 60 s (fixture): o shell de 2 min atrás morreu com o processo anterior.
    c.openSession(730, 'sess-r', { status: 'idle', startedAt: t0 - 60_000 });
    c.watcher.boot();
    expect(c.agent('.claude:730')).toMatchObject({ status: 'idle' });
    expect(c.agent('.claude:730')!.shells).toBeUndefined();
  });

  it('primeiro plano: entra em shells (background false) e sai no resultado; aprovação pendente esconde o comando', () => {
    const t0 = c.now();
    writeLines(c.transcript('sess-p'), [
      L.prompt('Instala tudo', { at: t0 - 40_000 }),
      L.assistant([L.tool('fg1', 'Bash', { command: 'npm ci', description: 'Instalar as dependências' })], { at: t0 - 30_000, stop: 'tool_use' }),
    ]);
    c.openSession(740, 'sess-p', { status: 'waiting', waitingFor: 'permission' });
    c.watcher.boot();
    const id = '.claude:740';
    expect(c.agent(id)!.shells).toBeUndefined();
    c.advance(5_000);
    c.openSession(740, 'sess-p', { status: 'busy' });
    c.poll();
    // O relógio do comando começa quando a aprovação termina.
    expect(c.agent(id)!.shells).toEqual([{ id: 'fg1', label: 'Instalar as dependências', command: 'npm ci', startedAt: t0, background: false, kind: 'shell' }]);
    c.advance(30_000);
    c.poll();
    // 30 s sem nada novo no transcript: continua mostrando o comando (não "Pensando…").
    expect(c.agent(id)).toMatchObject({ status: 'working', activity: { kind: 'run', text: 'Instalando dependências' } });
    appendLines(c.transcript('sess-p'), [L.result('fg1', 'added 812 packages', { at: c.now() })]);
    c.poll();
    expect(c.agent(id)!.shells).toBeUndefined();
    // Comando em primeiro plano não gera ShellDone.
    expect(c.agent(id)!.recent.some((x) => x.tool === 'ShellDone')).toBe(false);
  });

  it('boot: o fim do arquivo reconstrói o que roda e mostra o que já terminou (no feed, sem aviso)', () => {
    const t0 = c.now();
    writeLines(c.transcript('sess-b'), [
      ...backgroundTurn(t0 - 40_000, 'b1', 'bfeito'),
      L.shellNotification('queue', { taskId: 'bfeito', toolUseId: 'b1', status: 'completed', summary: 'x (exit code 0)' }, { at: t0 - 20_000 }),
      L.shellNotification('message', { taskId: 'bfeito', toolUseId: 'b1', status: 'completed' }, { at: t0 - 20_000 }),
      ...backgroundTurn(t0 - 15_000, 'b2', 'brodando', { command: 'npm run build', description: 'Build de produção', run_in_background: true }),
    ]);
    c.openSession(750, 'sess-b', { status: 'shell' });
    c.watcher.boot();
    c.notices.push(...c.office.commit().notices);
    const a = c.agent('.claude:750')!;
    expect(a.shells?.map((j) => [j.id, j.label])).toEqual([['brodando', 'Build de produção']]);
    expect(a.activity?.text).toBe('Esperando o shell: Build de produção');
    expect(c.office.recentFeed(50).filter((f) => f.activity.tool === 'ShellDone').map((f) => f.activity.text)).toEqual(['Shell terminou: Rodar a suíte completa (20s)']);
    expect(c.notices).toEqual([]);
  });

  it('subagente: Bash dele em segundo plano, notificado no transcript do principal', () => {
    const t0 = c.now();
    writeLines(c.transcript('sess-u'), [L.prompt('Delegando', { at: t0 - 5_000 })]);
    c.openSession(760, 'sess-u', { status: 'busy' });
    c.watcher.boot();
    c.subFile('sess-u', 'sub1', { agentType: 'general-purpose', toolUseId: 'toolu_sub' }, [
      L.prompt('Roda os testes', { agentId: 'sub1', at: t0 - 1_000 }),
      L.assistant([L.tool('toolu_sb', 'Bash', { command: 'pytest -q', description: 'Rodar os testes', run_in_background: true })], { agentId: 'sub1', at: t0 }),
      L.bgLaunched('toolu_sb', 'bsub1', { agentId: 'sub1', at: t0 + 100 }),
    ]);
    c.poll();
    expect(c.agent('sess-u:sub1')!.shells?.map((j) => j.id)).toEqual(['bsub1']);
    expect(c.agent('.claude:760')!.shells).toBeUndefined();
    appendLines(c.transcript('sess-u'), [L.shellNotification('queue', { taskId: 'bsub1', toolUseId: 'toolu_sb', status: 'completed' }, { at: c.now() + 5_000 })]);
    c.poll();
    const sub = c.agent('sess-u:sub1')!;
    expect(sub.shells).toBeUndefined();
    expect(sub.activity).toMatchObject({ tool: 'ShellDone', text: 'Shell terminou: Rodar os testes (5s)' });
  });

  it('/clear e sessão encerrada limpam os shells', () => {
    const t0 = c.now();
    writeLines(c.transcript('sess-c1'), backgroundTurn(t0 - 5_000));
    c.openSession(770, 'sess-c1', { status: 'shell' });
    c.watcher.boot();
    expect(c.agent('.claude:770')!.shells).toHaveLength(1);
    writeLines(c.transcript('sess-c2'), [L.prompt('Começando de novo')]);
    c.openSession(770, 'sess-c2', { status: 'idle' });
    c.poll();
    expect(c.agent('.claude:770')!.shells).toBeUndefined();
    writeLines(c.transcript('sess-c3'), backgroundTurn(c.now() - 1_000, 'b3', 'b3x'));
    c.openSession(770, 'sess-c3', { status: 'shell' });
    c.poll();
    expect(c.agent('.claude:770')!.shells).toHaveLength(1);
    c.closeSession(770);
    c.poll();
    c.advance(2_000);
    c.poll();
    expect(c.agent('.claude:770')).toMatchObject({ status: 'offline' });
    expect(c.agent('.claude:770')!.shells).toBeUndefined();
  });
});

describe('ClaudeWatcher — shell lançado no começo de um transcript maior que a janela do boot', () => {
  it('entra quando o começo do arquivo é lido; o que terminou dentro da janela não volta', async () => {
    const c = setup({ tailBytes: 3_000 });
    try {
      const t0 = c.now() - 600_000;
      const lines = [
        L.assistant([L.tool('cedo', 'Bash', { command: 'npm run e2e', description: 'Testes de ponta a ponta', run_in_background: true })], { at: t0 }),
        L.bgLaunched('cedo', 'bcedo', { at: t0 + 100 }),
        L.assistant([L.tool('fim', 'Bash', { command: 'npm run build', description: 'Build', run_in_background: true })], { at: t0 + 200 }),
        L.bgLaunched('fim', 'bfim', { at: t0 + 300 }),
        ...Array.from({ length: 30 }, (_, i) => L.assistant([L.tool(`r${i}`, 'Read', { file_path: `${CWD}/src/arquivo${i}.ts` })], { at: t0 + 1_000 + i * 1_000 })),
        L.shellNotification('queue', { taskId: 'bfim', toolUseId: 'fim', status: 'completed' }, { at: t0 + 50_000 }),
        L.assistant([L.text('Pronto.')], { at: t0 + 51_000, stop: 'end_turn' }),
      ];
      writeLines(c.transcript('sess-g'), lines);
      c.openSession(800, 'sess-g', { status: 'shell', startedAt: t0 - 60_000 });
      c.watcher.boot();
      expect(c.agent('.claude:800')!.shells).toBeUndefined();
      await c.watcher.idle();
      c.poll();
      const a = c.agent('.claude:800')!;
      expect(a.shells?.map((j) => [j.id, j.label, j.startedAt])).toEqual([['bcedo', 'Testes de ponta a ponta', t0 + 100]]);
      expect(a.activity?.text).toBe('Esperando o shell: Testes de ponta a ponta');
    } finally {
      c.watcher.stop();
      c.tmp.cleanup();
    }
  });
});

describe('ClaudeWatcher — sessão que troca de worktree', () => {
  let c: Ctx;
  beforeEach(() => {
    c = setup();
  });
  afterEach(() => {
    c.watcher.stop();
    c.tmp.cleanup();
  });

  it('segue o transcript movido para o projeto novo, muda de sala e mantém os subagentes', () => {
    const NEW = '/projetos/loja/.claude/worktrees/t1.2-sync';
    writeLines(c.transcript('sess-a'), [
      L.prompt('Arruma o total do carrinho', { at: c.now() - 5000 }),
      L.assistant([L.tool('r1', 'Read', { file_path: `${CWD}/src/Cart.tsx` })], { at: c.now() - 4000 }),
    ]);
    c.openSession(100, 'sess-a');
    c.watcher.boot();
    c.office.commit();
    appendLines(c.transcript('sess-a'), [L.assistant([L.tool('toolu_f', 'Agent', { description: 'Mapear arquivos', subagent_type: 'Explore', prompt: 'x' })])]);
    const oldSub = c.subFile('sess-a', 'f1', { agentType: 'Explore', description: 'Mapear arquivos', toolUseId: 'toolu_f', spawnDepth: 1, requestShape: 'foreground' }, [
      L.prompt('Mapeie os arquivos do carrinho', { agentId: 'f1' }),
      L.assistant([L.tool('g1', 'Grep', { pattern: 'useCart' })], { agentId: 'f1' }),
    ]);
    c.poll();
    const mainId = '.claude:100';
    expect(c.agent('sess-a:f1')).toMatchObject({ status: 'working', roomId: CWD });
    const toolCalls = c.agent(mainId)!.stats.toolCalls;

    // O Claude Code entra na worktree: transcript e pasta da sessão vão para o projeto do cwd novo.
    const oldProject = join(c.dir, 'projects', encodeCwd(CWD));
    const newProject = join(c.dir, 'projects', encodeCwd(NEW));
    mkdirSync(newProject, { recursive: true });
    renameSync(c.transcript('sess-a'), join(newProject, 'sess-a.jsonl'));
    renameSync(join(oldProject, 'sess-a'), join(newProject, 'sess-a'));
    c.openSession(100, 'sess-a', { cwd: NEW });
    c.advance(4_000);
    c.poll();

    appendLines(join(newProject, 'sess-a.jsonl'), [L.assistant([L.tool('e1', 'Edit', { file_path: `${NEW}/src/Cart.tsx` })])]);
    appendLines(oldSub.replace(oldProject, newProject), [L.assistant([L.tool('g2', 'Grep', { pattern: 'total' })], { agentId: 'f1' })]);
    c.advance(1_000);
    c.poll();

    const main = c.agent(mainId)!;
    expect(main.roomId).toBe(NEW);
    expect(main.activity?.text).toBe('Editando Cart.tsx');
    // Mesmo arquivo, só mudou de pasta: nada é contado de novo.
    expect(main.stats.toolCalls).toBe(toolCalls + 1);
    expect(c.agent('sess-a:f1')).toMatchObject({ status: 'working', roomId: NEW });
    expect(c.agent('sess-a:f1')!.activity?.text).toBe('Buscando “total”');
    c.advance(1_000);
    c.poll();
    expect(c.office.commit().snapshot.rooms.map((r) => r.id)).toEqual([NEW]);
  });

  describe('transcript que fica no projeto de origem', () => {
    const NEW = '/projetos/loja/.claude/worktrees/t2';
    const meta = (toolUseId: string) => ({ agentType: 'Explore', description: 'Mapear arquivos', toolUseId, spawnDepth: 1 });
    const lines = (agentId: string, at = c.now()) => [
      L.prompt('Mapeie os arquivos', { agentId, at }),
      L.assistant([L.tool(`g-${agentId}`, 'Grep', { pattern: 'useCart' })], { agentId, at }),
    ];

    function openInOrigin() {
      writeLines(c.transcript('sess-a'), [L.prompt('Arruma o total do carrinho', { at: c.now() - 5000 })]);
      c.openSession(100, 'sess-a');
      c.watcher.boot();
      c.poll();
    }
    function enter(cwd: string) {
      c.openSession(100, 'sess-a', { cwd });
      c.advance(6_000);
      c.poll();
    }

    it('mostra os subagentes gravados no projeto do cwd novo e continua vendo os do projeto de origem', () => {
      openInOrigin();
      c.subFile('sess-a', 'f1', meta('toolu_1'), lines('f1'));
      c.poll();
      enter(NEW);
      const path = c.subFile('sess-a', 'f2', meta('toolu_2'), lines('f2'), undefined, NEW);
      c.poll();
      expect(c.agent('sess-a:f1')).toMatchObject({ status: 'working', roomId: NEW });
      expect(c.agent('sess-a:f2')).toMatchObject({ status: 'working', roomId: NEW });

      appendLines(path, [L.assistant([L.tool('g2', 'Grep', { pattern: 'total' })], { agentId: 'f2' })]);
      c.poll();
      expect(c.agent('sess-a:f2')!.activity?.text).toBe('Buscando “total”');
    });

    it('subagente do worktree retomado depois que a sessão voltou ao projeto de origem reaparece', () => {
      openInOrigin();
      enter(NEW);
      const path = c.subFile('sess-a', 'f2', meta('toolu_2'), lines('f2'), undefined, NEW);
      c.poll();
      appendLines(path, [L.result('g-f2', 'ok', { agentId: 'f2' }), L.assistant([L.text('Pronto.')], { agentId: 'f2', stop: 'end_turn' })]);
      enter(CWD);
      expect(c.agent('sess-a:f2')!.status).toBe('done');
      c.advance(26_000);
      c.poll();
      expect(c.agent('sess-a:f2')).toBeUndefined();

      appendLines(path, lines('f2'));
      c.poll();
      c.poll();
      expect(c.agent('sess-a:f2')).toMatchObject({ status: 'working' });
    });

    it('subagentes antigos do worktree não voltam quando a sessão entra nele de novo', () => {
      openInOrigin();
      const old = c.subFile('sess-a', 'f0', meta('toolu_0'), lines('f0', c.now() - 3_600_000), undefined, NEW);
      utimesSync(old, (c.now() - 3_600_000) / 1000, (c.now() - 3_600_000) / 1000);
      enter(NEW);
      expect(c.agent('sess-a:f0')).toBeUndefined();
    });

    const finish = (path: string, agentId: string) =>
      appendLines(path, [L.result(`g-${agentId}`, 'ok', { agentId }), L.assistant([L.text('Pronto.')], { agentId, stop: 'end_turn' })]);
    /** Conclui o subagente e espera ele sair do escritório; falha se ele voltar em algum dos ciclos seguintes. */
    function expectLeavesForGood(id: string) {
      c.advance(6_000);
      c.poll();
      expect(c.agent(id)!.status).toBe('done');
      c.advance(26_000);
      c.poll();
      expect(c.agent(id)).toBeUndefined();
      for (let i = 0; i < 3; i++) {
        c.advance(1_000);
        c.poll();
        expect(c.agent(id)).toBeUndefined();
      }
    }

    it('subagente concluído não reaparece por causa da cópia dele em outra pasta', () => {
      openInOrigin();
      enter(NEW);
      const path = c.subFile('sess-a', 'f1', meta('toolu_1'), lines('f1'));
      c.poll();
      const copy = c.subFile('sess-a', 'f1', meta('toolu_1'), [], undefined, NEW);
      copyFileSync(path, copy);
      c.poll();
      finish(path, 'f1');
      copyFileSync(path, copy);
      expectLeavesForGood('sess-a:f1');
    });

    it('cwd que só muda maiúsculas e minúsculas é a mesma pasta', () => {
      const UPPER = NEW.replace(/t2$/, 'T2');
      const project = (cwd: string) => join(c.dir, 'projects', encodeCwd(cwd));
      openInOrigin();
      enter(NEW);
      const path = c.subFile('sess-a', 'f2', meta('toolu_2'), lines('f2'), undefined, NEW);
      c.subFile('sess-a', 'w1', { agentType: 'workflow-subagent' }, lines('w1'), 'wf_1', NEW);
      // Onde o sistema de arquivos diferencia (Linux), um link faz os dois caminhos levarem à mesma pasta.
      if (!existsSync(project(UPPER))) symlinkSync(project(NEW), project(UPPER));
      c.poll();
      const subagents = () => c.agent('.claude:100')!.stats.subagents;
      expect(subagents()).toBe(1);
      finish(path, 'f2');
      enter(UPPER);
      expect(subagents()).toBe(1);
      expectLeavesForGood('sess-a:f2');
    });

    it('só o transcript muda de pasta: os subagentes que ficaram na antiga não voltam, e o aberto continua', () => {
      openInOrigin();
      const done = c.subFile('sess-a', 'f1', meta('toolu_1'), lines('f1'));
      c.poll();
      finish(done, 'f1');
      expectLeavesForGood('sess-a:f1');
      const open = c.subFile('sess-a', 'f2', meta('toolu_2'), lines('f2'));
      c.poll();

      const newProject = join(c.dir, 'projects', encodeCwd(NEW));
      mkdirSync(newProject, { recursive: true });
      renameSync(c.transcript('sess-a'), join(newProject, 'sess-a.jsonl'));
      enter(NEW);
      c.poll();
      expect(c.agent('sess-a:f1')).toBeUndefined();
      appendLines(open, [L.assistant([L.tool('g2', 'Grep', { pattern: 'total' })], { agentId: 'f2' })]);
      c.poll();
      expect(c.agent('sess-a:f2')!.activity?.text).toBe('Buscando “total”');
      appendLines(open, [L.result('g2', 'ok', { agentId: 'f2' })]);
      finish(open, 'f2');
      expectLeavesForGood('sess-a:f2');
    });

    it('a pasta da sessão muda um ciclo depois do transcript: o subagente aberto continua sendo acompanhado', () => {
      openInOrigin();
      const path = c.subFile('sess-a', 'f1', meta('toolu_1'), lines('f1'));
      c.poll();

      const newProject = join(c.dir, 'projects', encodeCwd(NEW));
      mkdirSync(newProject, { recursive: true });
      renameSync(c.transcript('sess-a'), join(newProject, 'sess-a.jsonl'));
      enter(NEW);
      renameSync(join(c.dir, 'projects', encodeCwd(CWD), 'sess-a'), join(newProject, 'sess-a'));
      const moved = join(newProject, 'sess-a', 'subagents', basename(path));
      c.advance(6_000);
      c.poll();

      appendLines(moved, [L.assistant([L.tool('g2', 'Grep', { pattern: 'total' })], { agentId: 'f1' })]);
      c.poll();
      expect(c.agent('sess-a:f1')!.activity?.text).toBe('Buscando “total”');
      appendLines(moved, [L.result('g2', 'ok', { agentId: 'f1' })]);
      finish(moved, 'f1');
      expectLeavesForGood('sess-a:f1');
    });

    it('o mesmo agente de workflow copiado em duas pastas conta uma vez', () => {
      openInOrigin();
      enter(NEW);
      c.subFile('sess-a', 'w1', { agentType: 'workflow-subagent' }, lines('w1'), 'wf_1');
      c.subFile('sess-a', 'w1', { agentType: 'workflow-subagent' }, lines('w1'), 'wf_1', NEW);
      c.advance(6_000);
      c.poll();
      expect(c.agent('.claude:100')!.stats.subagents).toBe(1);
    });

    it('agentes de workflow do worktree usam o journal da própria pasta', () => {
      openInOrigin();
      enter(NEW);
      const path = c.subFile('sess-a', 'w1', { agentType: 'workflow-subagent' }, lines('w1'), 'wf_1', NEW);
      writeLines(join(dirname(path), 'journal.jsonl'), [JSON.stringify({ type: 'started', agentId: 'w1', label: 'Revisar carrinho' })]);
      c.poll();
      expect(c.agent('sess-a:w1')).toMatchObject({ status: 'working', title: 'Revisar carrinho' });
    });
  });
});

describe('ClaudeWatcher — compactações', () => {
  const boundary = (trigger?: string) => L.system('compact_boundary', trigger ? { compactMetadata: { trigger } } : {});
  const reads = (n: number, from = 0) => Array.from({ length: n }, (_, i) => L.assistant([L.tool(`r${from + i}`, 'Read', { file_path: `${CWD}/src/arquivo${from + i}.ts` })]));

  it('COMPACT-08 e COMPACT-10: agente principal com janela + prefixo + linha ao vivo', async () => {
    const c = setup({ tailBytes: 1_500 });
    try {
      writeLines(c.transcript('sess-c'), [boundary('auto'), ...reads(30), boundary('manual'), boundary()]);
      c.openSession(900, 'sess-c');
      c.watcher.boot();
      c.notices.push(...c.office.commit().notices);
      // Só a janela final foi lida: o prefixo (1 fronteira) ainda não entrou.
      expect(c.agent('.claude:900')!.stats.compactions).toBeLessThan(3);
      await c.watcher.idle();
      c.poll();
      expect(c.agent('.claude:900')!.stats.compactions).toBe(3);

      appendLines(c.transcript('sess-c'), [boundary('auto')]);
      c.poll();
      expect(c.agent('.claude:900')!.stats.compactions).toBe(4);
    } finally {
      c.watcher.stop();
      c.tmp.cleanup();
    }
  });

  it('COMPACT-09: releitura do começo não acumula o valor anterior', async () => {
    const c = setup({ tailBytes: 1_500 });
    try {
      writeLines(c.transcript('sess-d'), [boundary(), ...reads(30), boundary(), boundary()]);
      c.openSession(901, 'sess-d');
      c.watcher.boot();
      await c.watcher.idle();
      c.poll();
      expect(c.agent('.claude:901')!.stats.compactions).toBe(3);

      // Arquivo substituído por outro menor, com 2 fronteiras.
      writeLines(c.transcript('sess-d'), [boundary(), ...reads(2), boundary()]);
      c.poll();
      await c.watcher.idle();
      c.poll();
      expect(c.agent('.claude:901')!.stats.compactions).toBe(2);
    } finally {
      c.watcher.stop();
      c.tmp.cleanup();
    }
  });

  it('COMPACT-07 e COMPACT-11: subagente grande conta as fronteiras do começo do próprio transcript e não soma ao principal', async () => {
    const c = setup({ tailBytes: 600 });
    try {
      writeLines(c.transcript('sess-a'), [
        L.prompt('Mapeia o projeto', { at: c.now() - 5000 }),
        L.assistant([L.tool('toolu_s', 'Agent', { description: 'Mapear tudo', subagent_type: 'Explore', prompt: 'x' })], { at: c.now() - 4000 }),
      ]);
      c.openSession(902, 'sess-a');
      c.watcher.boot();
      const work = Array.from({ length: 12 }, (_, i) => L.assistant([L.tool(`g${i}`, 'Grep', { pattern: `padrao${i}` })], { agentId: 'sg1' }));
      c.subFile('sess-a', 'sg1', { agentType: 'Explore', description: 'Mapear tudo', toolUseId: 'toolu_s', spawnDepth: 1, requestShape: 'foreground' }, [
        boundary('auto'),
        boundary(),
        ...work,
      ]);
      c.poll();
      await c.watcher.idle();
      c.poll();
      expect(c.agent('sess-a:sg1')!.stats.compactions).toBe(2);
      expect(c.agent('.claude:902')!.stats.compactions).toBeUndefined();
    } finally {
      c.watcher.stop();
      c.tmp.cleanup();
    }
  });
});
