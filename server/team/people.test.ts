import { describe, expect, it } from 'vitest';
import { TeamPeople } from './people';

describe('TeamPeople', () => {
  it('só quem está online e com chave válida; a identidade fica em cache até a chave mudar', async () => {
    const online = new Set(['ana@example.com', 'rui@example.com', 'dup@example.com']);
    const keys: Record<string, string> = { '/k/ana': 'k1', '/k/rui': 'k2', '/k/dup': 'k1' };
    let calls = 0;
    const people = new TeamPeople({
      acl: {
        people: () => [
          { email: 'ana@example.com', keyFile: '/k/ana', sector: 'Vendas' },
          { email: 'rui@example.com', keyFile: '/k/rui' },
          { email: 'off@example.com', keyFile: '/k/ana' },
          { email: 'dup@example.com', keyFile: '/k/dup' },
        ],
        accountsOf: () => new Set(['paperclip-a']),
      },
      paperclip: (file) => {
        const key = keys[file];
        if (!key) return undefined;
        return {
          key,
          call: async () => {
            calls++;
            return key === 'k1' ? { status: 200, data: { user: { id: 'u1', name: 'Ana' }, companyIds: ['c1'] } } : { status: 401, data: {} };
          },
        };
      },
      online: (e) => online.has(e),
    });
    const [ana, ...rest] = await people.list();
    expect(rest).toEqual([]);
    expect(ana).toMatchObject({ userId: 'u1', name: 'Ana', companyIds: ['c1'], sector: 'Vendas' });
    expect([ana.allows('paperclip-a'), ana.allows('paperclip-b')]).toEqual([true, false]);
    const before = calls;
    await people.list();
    expect(calls).toBe(before + 1); // só a chave inválida é perguntada de novo
    keys['/k/ana'] = 'k3';
    online.delete('dup@example.com');
    expect(await people.list()).toEqual([]);
  });

  it('everyone: todas com chave válida, online ou não, cada conta uma vez', async () => {
    const people = new TeamPeople({
      acl: { people: () => [{ email: 'a@x', keyFile: '/k/a' }, { email: 'b@x', keyFile: '/k/b' }, { email: 'c@x', keyFile: '/k/a' }, { email: 'd@x', keyFile: '/k/ruim' }], accountsOf: () => undefined },
      paperclip: (file) =>
        file === '/k/ruim' ? undefined : { key: file, call: async () => ({ status: 200, data: { user: { id: `u${file}`, name: file.slice(3).toUpperCase() } } }) },
      online: () => false,
    });
    expect(await people.everyone()).toEqual({ list: [{ userId: 'u/k/a', name: 'A' }, { userId: 'u/k/b', name: 'B' }], failed: 0 });
  });
});
