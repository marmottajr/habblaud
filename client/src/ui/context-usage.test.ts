import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../../shared/i18n';
import { contextLevel, contextView } from './context-usage';

describe('contexto do agente', () => {
  afterEach(() => setLocale('pt-BR'));

  it('com a janela informada: tokens, porcentagem e faixa', () => {
    expect(contextView({ kind: 'main', context: { tokens: 154_000, window: 200_000 } })).toEqual({
      tokens: 154_000,
      window: 200_000,
      pct: 77,
      level: 'warn',
      text: '154 k de 200 k (77%)',
    });
    expect(contextView({ kind: 'main', provider: 'claude', context: { tokens: 25_177, window: 1_000_000 } })?.text).toBe('25,2 k de 1 M (3%)');
  });

  it('sem a janela: só os tokens, sem porcentagem nem faixa', () => {
    expect(contextView({ kind: 'main', context: { tokens: 154_321 } })).toEqual({ tokens: 154_321, text: '154,3 k' });
    expect(contextView({ kind: 'main', context: { tokens: 1_000, window: 0 } })).toEqual({ tokens: 1_000, text: '1 k' });
  });

  it('desligado, sem dado, subagente, Codex, Grok e externos: nada', () => {
    const context = { tokens: 10_000, window: 200_000 };
    expect(contextView({ kind: 'main', context }, false)).toBeNull();
    expect(contextView({ kind: 'main' })).toBeNull();
    expect(contextView({ kind: 'sub', context })).toBeNull();
    for (const provider of ['codex', 'grok', 'external', 'opencode'] as const) expect(contextView({ kind: 'main', provider, context })).toBeNull();
    expect(contextView({ kind: 'main', context: { tokens: Number.NaN } })).toBeNull();
  });

  it('passou da janela: 100%; faixas em 60% e 85%', () => {
    expect(contextView({ kind: 'main', context: { tokens: 230_000, window: 200_000 } })).toMatchObject({ pct: 100, level: 'crit' });
    expect([0, 60, 61, 85, 86, 100].map(contextLevel)).toEqual(['ok', 'ok', 'warn', 'warn', 'crit', 'crit']);
  });

  it('traduzido', () => {
    setLocale('en');
    expect(contextView({ kind: 'main', context: { tokens: 154_000, window: 200_000 } })?.text).toBe('154 k of 200 k (77%)');
  });
});
