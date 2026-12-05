// Leitura dos JSON do Grok Build: registro, resumo, uso, sinais e o fim de updates.jsonl.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../../test/fixtures';
import {
  foldEffects,
  parseActiveSession,
  parseSummary,
  parseUpdateLine,
  parseUsage,
  readActiveSessions,
  readNewLines,
  readSignals,
  USD_TICKS,
} from './read';

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups) c();
  cleanups = [];
});

const NOW = 1_700_000_000_000;

function line(v: unknown): string {
  return `${JSON.stringify(v)}\n`;
}

describe('arquivos do Grok Build', () => {
  it('active_sessions: camelCase e snake_case; ausente, vazio e rasgado', () => {
    expect(parseActiveSession({ session_id: 's1', pid: 10, cwd: 'C:\\Users\\ana\\proj', opened_at: '2026-01-01T00:00:00.000Z' })).toMatchObject({
      sessionId: 's1',
      pid: 10,
      cwd: 'C:\\Users\\ana\\proj',
    });
    expect(parseActiveSession({ sessionId: 's2', pid: 11, cwd: '/work' })?.sessionId).toBe('s2');
    expect(parseActiveSession({ session_id: '../x', pid: 0, cwd: '/work' })).toBeUndefined();
    const tmp = tempDir();
    cleanups.push(tmp.cleanup);
    expect(readActiveSessions(tmp.dir)).toEqual([]);
    writeFileSync(join(tmp.dir, 'active_sessions.json'), '   \n');
    expect(readActiveSessions(tmp.dir)).toEqual([]);
    writeFileSync(join(tmp.dir, 'active_sessions.json'), '{');
    expect(readActiveSessions(tmp.dir)).toBeUndefined();
    writeFileSync(join(tmp.dir, 'active_sessions.json'), JSON.stringify([{ sessionId: 's1', pid: 10, cwd: '/work' }, { pid: 1 }]));
    expect(readActiveSessions(tmp.dir)).toEqual([{ sessionId: 's1', pid: 10, cwd: '/work' }]);
  });

  it('summary: título gerado, modelo, subagente e branch', () => {
    expect(parseSummary({
      info: { id: 's1', cwd: 'C:\\Users\\ana\\proj' },
      generated_title: 'Arrumar o login',
      session_summary: 'outro',
      current_model_id: 'grok-4',
      session_kind: 'subagent',
      parent_session_id: 'pai',
      head_branch: 'main',
      agent_name: 'Explore',
      created_at: '2026-01-01T00:00:00.000Z',
    })).toMatchObject({
      cwd: 'C:\\Users\\ana\\proj',
      title: 'Arrumar o login',
      model: 'grok-4',
      sessionKind: 'subagent',
      parentSessionId: 'pai',
      branch: 'main',
      agentName: 'Explore',
    });
    expect(parseSummary({ current_model_id: { id: 'grok-4-fast' } })?.model).toBe('grok-4-fast');
  });

  it('usage: tokens somam o cache; o custo sai dos ticks e some quando é parcial', () => {
    expect(USD_TICKS).toBe(10_000_000_000);
    expect(parseUsage({
      session: { inputTokens: 100, cachedReadTokens: 40, cacheCreationTokens: 10, outputTokens: 20, costUsdTicks: 5_000_000_000 },
    })).toEqual({ tokensIn: 150, tokensOut: 20, costUSD: 0.5 });
    expect(parseUsage({ session: { input_tokens: 1, output_tokens: 2, cost_usd_ticks: 126_890_500 } })?.costUSD).toBeCloseTo(0.01268905);
    expect(parseUsage({ session: { inputTokens: 1, outputTokens: 2, costUsdTicks: 5_000_000_000, costIsPartial: true } })?.costUSD).toBeUndefined();
    expect(parseUsage({ session: { inputTokens: 1, outputTokens: 2, costUsdTicks: 5_000_000_000, usageIsIncomplete: true } })?.costUSD).toBeUndefined();
    expect(parseUsage({ total: 1 })).toBeUndefined();
  });

  it('updates.jsonl: envelope, formato antigo, linha rasgada e o estado do turno', () => {
    const tool = parseUpdateLine(line({
      timestamp: 1_700_000_000,
      method: 'session/update',
      params: { update: { sessionUpdate: 'tool_call', toolCallId: 't1', kind: 'execute', status: 'pending', rawInput: { command: 'npm test' }, title: 'Run tests' } },
    }).trim(), NOW);
    expect(tool).toMatchObject({ type: 'tool', id: 't1', started: true, open: true });
    const old = parseUpdateLine(JSON.stringify({ sessionId: 's1', update: { sessionUpdate: 'tool_call_update', tool_call_id: 't1', kind: 'read', status: 'completed', rawInput: { path: 'C:\\src\\login.ts' } } }), NOW);
    expect(old).toMatchObject({ type: 'tool', id: 't1', started: false, open: false });
    const end = parseUpdateLine(JSON.stringify({ timestamp: 1_700_000_001, method: '_x.ai/session/update', params: { update: { sessionUpdate: 'turn_completed' } } }), NOW);
    expect(end).toMatchObject({ type: 'turn-end' });
    expect(parseUpdateLine('{', NOW)).toBeUndefined();
    const fold = foldEffects([tool!, old!, end!].filter(Boolean));
    expect(fold.status).toBe('idle');
    expect(fold.toolCalls).toBe(1);
    const open = foldEffects([tool!]);
    expect(open.status).toBe('working');
    expect(open.activity?.desc.text).toBe('Rodando testes');

    const tmp = tempDir();
    cleanups.push(tmp.cleanup);
    const path = join(tmp.dir, 'updates.jsonl');
    mkdirSync(tmp.dir, { recursive: true });
    writeFileSync(path, `${line({ timestamp: 1, method: 'session/update', params: { update: { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'oi' } } } })}{"timestamp":2`);
    const tail = readNewLines(path, 0);
    expect(tail?.lines).toHaveLength(1);
    expect(tail && tail.offset < tail.size).toBe(true);
    const again = readNewLines(path, tail!.offset);
    expect(again?.lines).toEqual([]);
  });

  it('signals.json: contagens em camelCase', () => {
    const tmp = tempDir();
    cleanups.push(tmp.cleanup);
    writeFileSync(join(tmp.dir, 'signals.json'), JSON.stringify({ toolCallCount: 7, compactionCount: 1, agentLinesAdded: 3, agentLinesRemoved: 1 }));
    expect(readSignals(tmp.dir)).toEqual({ toolCalls: 7, compactions: 1, linesAdded: 3, linesRemoved: 1 });
  });
});
