// Validação do corpo de POST /api/external/events e de POST /api/external/usage.
import { describe, expect, it } from 'vitest';
import { HttpError } from '../http/app';
import { parseExternalEvent, parseExternalUsage } from './http';

function err(raw: unknown): string {
  try {
    parseExternalEvent(raw);
  } catch (e) {
    expect(e).toBeInstanceOf(HttpError);
    expect((e as HttpError).status).toBe(400);
    return (e as Error).message;
  }
  throw new Error('esperava recusa');
}

describe('parseExternalEvent', () => {
  it('aceita o mínimo e normaliza a ferramenta', () => {
    expect(parseExternalEvent({ tool: 'Grok', session: 's1', event: 'start', cwd: '/p' })).toEqual({ tool: 'grok', session: 's1', event: 'start', cwd: '/p' });
  });

  it('aceita caminho do Windows no cwd', () => {
    expect(parseExternalEvent({ tool: 'grok', session: 's', event: 'idle', cwd: 'C:\\Users\\x\\proj' }).cwd).toBe('C:\\Users\\x\\proj');
  });

  it('leva os campos opcionais; input só com toolName', () => {
    const ev = parseExternalEvent({
      tool: 'grok',
      toolLabel: 'Grok',
      session: 's',
      event: 'activity',
      title: 't',
      model: 'm',
      text: 'x',
      kind: 'run',
      detail: 'd',
      toolName: 'Bash',
      input: { command: 'ls' },
    });
    expect(ev).toMatchObject({ toolLabel: 'Grok', title: 't', model: 'm', text: 'x', kind: 'run', detail: 'd', toolName: 'Bash', input: { command: 'ls' } });
    expect(parseExternalEvent({ tool: 'grok', session: 's', event: 'idle', input: { a: 1 } }).input).toBeUndefined();
  });

  it('recusa o que não serve', () => {
    expect(err(null)).toMatch(/objeto JSON/);
    expect(err({ session: 's', event: 'start' })).toMatch(/tool/);
    expect(err({ tool: 'Grok Bot', session: 's', event: 'start' })).toMatch(/tool/);
    expect(err({ tool: 'codex', session: 's', event: 'start' })).toMatch(/suporte próprio/);
    expect(err({ tool: 'claude', session: 's', event: 'start' })).toMatch(/suporte próprio/);
    expect(err({ tool: 'grok', event: 'start' })).toMatch(/session/);
    expect(err({ tool: 'grok', session: 's', event: 'explodir' })).toMatch(/event/);
    expect(err({ tool: 'grok', session: 's', event: 'start', cwd: 'relativo' })).toMatch(/absoluto/);
    expect(err({ tool: 'grok', session: 's', event: 'activity', kind: 'dançar' })).toMatch(/kind/);
    expect(err({ tool: 'grok', session: 's', event: 'start', title: 5 })).toMatch(/texto/);
    expect(err({ tool: 'grok', session: 'x'.repeat(201), event: 'start' })).toMatch(/200/);
  });

  it('leva launchedBy (a sessão do Claude Code que lançou a ferramenta)', () => {
    expect(parseExternalEvent({ tool: 'gemini', session: 's', event: 'start', cwd: '/p', launchedBy: ' ab12cd34-aaaa ' }).launchedBy).toBe('ab12cd34-aaaa');
    expect(parseExternalEvent({ tool: 'gemini', session: 's', event: 'start', cwd: '/p' })).not.toHaveProperty('launchedBy');
    expect(err({ tool: 'gemini', session: 's', event: 'start', launchedBy: 'x'.repeat(201) })).toMatch(/200/);
  });
});

describe('parseExternalUsage', () => {
  const W5 = { windowMinutes: 300, usedPercent: 34, resetsAt: 1_800_000_000_000 };
  const WEEK = { windowMinutes: 10080, usedPercent: 10 };

  function usageErr(raw: unknown): string {
    try {
      parseExternalUsage(raw);
    } catch (e) {
      expect(e).toBeInstanceOf(HttpError);
      expect((e as HttpError).status).toBe(400);
      return (e as Error).message;
    }
    throw new Error('esperava recusa');
  }

  it('aceita as janelas do plano, com o nome exibido e a hora da leitura', () => {
    expect(parseExternalUsage({ tool: 'Gemini', toolLabel: 'Gemini', windows: [W5, WEEK], fetchedAt: 1_700_000_000_000 })).toEqual({
      tool: 'gemini',
      toolLabel: 'Gemini',
      windows: [W5, WEEK],
      fetchedAt: 1_700_000_000_000,
    });
    expect(parseExternalUsage({ tool: 'gemini', windows: [WEEK], fetchedAt: 'ontem' })).toEqual({ tool: 'gemini', windows: [WEEK] });
  });

  it('recusa o que não serve', () => {
    expect(usageErr(null)).toMatch(/objeto JSON/);
    expect(usageErr({ tool: 'codex', windows: [W5] })).toMatch(/suporte próprio/);
    expect(usageErr({ tool: 'gemini' })).toMatch(/windows/);
    expect(usageErr({ tool: 'gemini', windows: [] })).toMatch(/windows/);
    expect(usageErr({ tool: 'gemini', windows: Array(9).fill(W5) })).toMatch(/windows/);
    expect(usageErr({ tool: 'gemini', windows: [{ ...W5, usedPercent: 101 }] })).toMatch(/janela/);
    expect(usageErr({ tool: 'gemini', windows: [{ ...W5, windowMinutes: 0 }] })).toMatch(/janela/);
    expect(usageErr({ tool: 'gemini', windows: [{ ...W5, resetsAt: 'amanhã' }] })).toMatch(/janela/);
  });
});
