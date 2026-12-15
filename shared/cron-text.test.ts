import { describe, expect, it } from 'vitest';
import { cronText } from './cron-text';

describe('cronText', () => {
  it('diz os formatos comuns e cala o resto', () => {
    expect(cronText('0 18 * * *')).toBe('todo dia às 18h');
    expect(cronText('10 9 * * 1-5')).toBe('dias úteis às 9h10');
    expect(cronText('30 7 * * 1')).toBe('segunda às 7h30');
    expect(cronText('0 9 * * 1,3,5')).toBe('segunda, quarta, sexta às 9h');
    expect(cronText('0 9 * * 0')).toBe('domingo às 9h');
    expect(cronText('0 9 5 * *')).toBe('todo dia 5 às 9h');
    expect(cronText('0 1 1-3 * *')).toBe('dias 1 a 3 de cada mês às 1h');
    expect(cronText('30 7 17 12 *')).toBe('todo ano em 17/12 às 7h30');
    for (const bad of ['*/5 * * * *', '0 9 * * MON', '0 9 1 * 1', '', undefined, '0 25 * * *']) expect(cronText(bad)).toBeUndefined();
  });
});
