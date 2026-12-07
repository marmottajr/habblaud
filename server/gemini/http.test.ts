import { describe, expect, it } from 'vitest';
import { geminiAccountOf, parseGeminiEvent } from './http';

describe('server/gemini/http', () => {
  it('parseGeminiEvent aceita eventos do Gemini CLI (snake_case) e do Antigravity (camelCase)', () => {
    expect(parseGeminiEvent({ account: '.gemini', geminiHome: '/home/u/.gemini', event: { hook_event_name: 'BeforeTool', session_id: 's1' } })).toEqual({
      account: '.gemini',
      geminiHome: '/home/u/.gemini',
      event: { hook_event_name: 'BeforeTool', session_id: 's1' },
    });
    expect(parseGeminiEvent({ account: '.gemini', event: { hookEventName: 'Stop', conversationId: 'c1' } })).toEqual({
      account: '.gemini',
      event: { hookEventName: 'Stop', conversationId: 'c1' },
    });
    expect(() => parseGeminiEvent({ event: { session_id: 's1' } })).toThrow();
  });

  it('geminiAccountOf resolve pelo caminho absoluto do host ou montado', () => {
    const entries = [
      { id: '.gemini~2', provider: 'gemini' as const, dir: '/gemini/.gemini~2', detected: { id: '.gemini~2', provider: 'gemini' as const, configDir: '/Users/u/.gemini-work', short: 'W', name: 'Gemini W', color: '#5cc97b' } },
    ];
    expect(geminiAccountOf(entries, '.gemini-work', '/Users/u/.gemini-work')).toBe('.gemini~2');
    expect(geminiAccountOf(entries, '.gemini', undefined)).toBe('.gemini');
  });
});
