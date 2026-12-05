// Fonte do Grok Build contra uma pasta falsa: sessão viva, turno, uso, subagente, processo morto e arquivo rasgado.
import { appendFileSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentInfo } from '../../../shared/types';
import { AccountsService } from '../../accounts/service';
import { setQuiet } from '../../log';
import { NameStore } from '../../model/names';
import { Office } from '../../model/office';
import { tempDir } from '../../test/fixtures';
import { encodeCwd } from './paths';
import { GONE_MS, GrokSource } from './source';

setQuiet(true);

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups) c();
  cleanups = [];
});

const SECRET = 'sk-habblaud-teste-nao-ler';

function line(v: unknown): string {
  return `${JSON.stringify(v)}\n`;
}

function harness() {
  const tmp = tempDir('habblaud-grok-');
  cleanups.push(tmp.cleanup);
  const grok = join(tmp.dir, '.grok');
  mkdirSync(join(grok, 'sessions'), { recursive: true });
  writeFileSync(join(grok, 'config.toml'), `api_key = "${SECRET}"\n`);
  writeFileSync(join(grok, 'auth.json'), `{"accessToken":"${SECRET}-auth"}`);
  const alive = new Set<number>([10, 11]);
  const clock = { t: 1_700_000_000_000 };
  const accounts = new AccountsService({ dirs: [], home: tmp.dir, env: {}, onChange: () => undefined });
  const office = new Office({
    names: new NameStore(null),
    version: 'teste',
    startedAt: clock.t,
    now: () => clock.t,
    accounts: (s) => accounts.list(s),
    sources: () => [],
    accountName: (id) => accounts.find(id)?.detected.name,
  });
  const source = new GrokSource({
    accounts,
    office,
    dirs: [grok],
    home: tmp.dir,
    env: {},
    now: () => clock.t,
    isAlive: (pid) => alive.has(pid),
    pollMs: 60_000,
  });
  const snap = () => office.commit().snapshot;
  const agents = (): AgentInfo[] => snap().agents;
  return { grok, alive, clock, source, accounts, agents, snap };
}

function session(grok: string, cwd: string, id: string, extra: { summary?: Record<string, unknown>; updates?: string; usage?: unknown; signals?: unknown } = {}): string {
  const dir = join(grok, 'sessions', encodeCwd(cwd), id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'summary.json'), JSON.stringify({
    info: { id, cwd },
    generated_title: 'Arrumar o login',
    current_model_id: 'grok-4',
    head_branch: 'main',
    created_at: '2026-01-01T00:00:00.000Z',
    ...extra.summary,
  }));
  if (extra.updates !== undefined) writeFileSync(join(dir, 'updates.jsonl'), extra.updates);
  if (extra.usage) writeFileSync(join(dir, 'usage.json'), JSON.stringify(extra.usage));
  if (extra.signals) writeFileSync(join(dir, 'signals.json'), JSON.stringify(extra.signals));
  return dir;
}

function active(grok: string, rows: unknown[]): void {
  writeFileSync(join(grok, 'active_sessions.json'), JSON.stringify(rows));
}

describe('fonte do Grok Build', () => {
  it('sessão viva vira personagem; o turno, o uso e a saída seguem os arquivos', () => {
    const h = harness();
    const cwd = '/work/app';
    const dir = session(h.grok, cwd, 's1', {
      updates: line({ timestamp: 1_700_000_000, method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'execute', status: 'pending', rawInput: { command: 'npm test' } } } }),
      usage: { session: { inputTokens: 100, cachedReadTokens: 50, outputTokens: 20, costUsdTicks: 5_000_000_000 } },
      signals: { toolCallCount: 4, agentLinesAdded: 3, agentLinesRemoved: 1 },
    });
    active(h.grok, [{ session_id: 's1', pid: 10, cwd, opened_at: '2026-01-01T00:00:00.000Z' }]);
    h.source.poll();
    const a = h.agents()[0];
    expect(a).toMatchObject({
      id: '.grok:s1',
      provider: 'grok',
      kind: 'main',
      roomId: cwd,
      status: 'working',
      title: 'Arrumar o login',
      model: 'grok-4',
      gitBranch: 'main',
      role: 'Agente principal (Grok Build)',
    });
    expect(a?.activity?.text).toBe('Rodando testes');
    expect(a?.stats).toMatchObject({ tokensIn: 150, tokensOut: 20, costUSD: 0.5, toolCalls: 4, linesAdded: 3, linesRemoved: 1 });
    expect(JSON.stringify(h.snap())).not.toContain(SECRET);
    // Um ciclo sem linha nova não encerra o turno.
    h.source.poll();
    expect(h.agents()[0]?.status).toBe('working');
    appendFileSync(join(dir, 'updates.jsonl'), line({ timestamp: 1_700_000_001, method: '_x.ai/session/update', params: { update: { sessionUpdate: 'turn_completed' } } }));
    h.source.poll();
    expect(h.agents()[0]?.status).toBe('idle');
    appendFileSync(join(dir, 'updates.jsonl'), line({ timestamp: 1_700_000_002, method: 'session/update', params: { update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'corrija o login' } } } }));
    h.source.poll();
    expect(h.agents()[0]?.status).toBe('working');
    expect(h.agents()[0]?.activity?.text).toContain('corrija o login');
    // Processo morto: fica na graça e depois sai.
    h.alive.delete(10);
    h.source.poll();
    expect(h.agents()[0]?.status).toBe('working');
    h.clock.t += GONE_MS;
    h.source.poll();
    expect(h.agents()[0]?.status).toBe('offline');
  });

  it('cwd do Windows vira a sala, e um subagente fica sob o principal', () => {
    const h = harness();
    const win = 'C:\\Users\\ana\\proj';
    session(h.grok, win, 's-win', { updates: '' });
    session(h.grok, '/work/app', 'pai');
    session(h.grok, '/work/app', 'filho', { summary: { session_kind: 'subagent', parent_session_id: 'pai', agent_name: 'Explore', generated_title: 'Olhar o teste' } });
    active(h.grok, [
      { session_id: 's-win', pid: 10, cwd: win },
      { session_id: 'filho', pid: 11, cwd: '/work/app' },
      { session_id: 'pai', pid: 10, cwd: '/work/app' },
    ]);
    h.source.poll();
    const winAgent = h.agents().find((a) => a.sessionId === 's-win');
    const child = h.agents().find((a) => a.sessionId === 'filho');
    expect(winAgent?.roomId).toBe(win);
    expect(child).toMatchObject({ kind: 'sub', parentId: '.grok:pai', role: 'Explore', provider: 'grok' });
    h.alive.delete(11);
    h.source.poll();
    h.clock.t += GONE_MS;
    h.source.poll();
    expect(h.agents().find((a) => a.sessionId === 'filho')?.status).toBe('done');
    expect(h.agents().find((a) => a.sessionId === 'pai')?.status).not.toBe('offline');
  });

  it('arquivo rasgado não apaga quem está no escritório; id com barra e processo morto ficam de fora', () => {
    const h = harness();
    session(h.grok, '/work/app', 's1');
    active(h.grok, [
      { session_id: 's1', pid: 10, cwd: '/work/app' },
      { session_id: '../etc', pid: 10, cwd: '/work/app' },
      { session_id: 'morta', pid: 99, cwd: '/work/app' },
    ]);
    h.source.poll();
    expect(h.agents().map((a) => a.sessionId)).toEqual(['s1']);
    writeFileSync(join(h.grok, 'active_sessions.json'), '{');
    h.source.poll();
    expect(h.agents().map((a) => a.sessionId)).toEqual(['s1']);
    expect(h.source.sources()[0]?.ok).toBe(false);
    unlinkSync(join(h.grok, 'active_sessions.json'));
    h.source.poll();
    h.clock.t += GONE_MS;
    h.source.poll();
    expect(h.agents()[0]?.status).toBe('offline');
  });

  it('sem pasta do grok a fonte não inventa conta', () => {
    const tmp = tempDir('habblaud-grok-vazio-');
    cleanups.push(tmp.cleanup);
    const accounts = new AccountsService({ dirs: [], home: tmp.dir, env: {}, onChange: () => undefined });
    const office = new Office({
      names: new NameStore(null),
      version: 'teste',
      startedAt: 0,
      now: () => 0,
      accounts: (s) => accounts.list(s),
      sources: () => [],
      accountName: (id) => accounts.find(id)?.detected.name,
    });
    const source = new GrokSource({ accounts, office, dirs: [], home: tmp.dir, env: { HABBLAUD_GROK_DIRS: '' }, now: () => 0, isAlive: () => false });
    source.poll();
    expect(source.sources()).toEqual([]);
    expect(accounts.allEntries().filter((a) => a.detected.provider === 'grok')).toEqual([]);
  });
});
