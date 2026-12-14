import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { link } from '../../scripts/paperclip-link';
import { HAS_POSIX_MODES } from './fixtures';

function paperclip(over: { email?: string; restricted?: boolean } = {}) {
  const revoked: string[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.slice(4);
    const key = new Headers(init.headers).get('authorization')?.slice(7);
    const reply = (status: number, data: unknown) => new Response(JSON.stringify(data), { status });
    if (path === '/cli-auth/challenges') return reply(201, { id: 'c1', token: 's', boardApiToken: 'temp', approvalUrl: 'https://paperclip.example.com/x' });
    if (path === '/cli-auth/challenges/c1') return reply(200, { status: 'approved' });
    if (path === '/cli-auth/me') return reply(200, { user: { email: over.email ?? 'ana@example.com' }, companyIds: ['co'], isInstanceAdmin: false });
    if (path === '/board-api-keys') return init.method === 'POST' ? reply(201, { token: 'final' }) : reply(over.restricted === false ? 200 : 403, {});
    if (path === '/cli-auth/revoke-current') {
      revoked.push(key!);
      return reply(200, {});
    }
    return reply(404, {});
  }) as unknown as typeof fetch;
  return { fake, revoked };
}

const run = (fake: typeof fetch, out: string) =>
  link({ email: 'ana@example.com', out, base: 'http://127.0.0.1:3100', days: 30, log: () => undefined, fetch: fake, sleep: async () => undefined });

describe('ligar a conta do Paperclip', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'habblaud-link-'));

  it('grava a chave com modo 600 mesmo sobre um arquivo aberto, e revoga só a provisória', async () => {
    const out = join(dir(), 'ana.token');
    writeFileSync(out, 'velha\n', { mode: 0o644 });
    const p = paperclip();
    await run(p.fake, out);
    expect(readFileSync(out, 'utf8')).toBe('final\n');
    if (HAS_POSIX_MODES) expect(statSync(out).mode & 0o777).toBe(0o600);
    expect(p.revoked).toEqual(['temp']);
  });

  it('outra conta ou chave sem restrição: nada gravado e tudo revogado', async () => {
    for (const [over, revoked] of [[{ email: 'bia@example.com' }, ['temp']], [{ restricted: false }, ['final', 'temp']]] as const) {
      const d = dir();
      const p = paperclip(over);
      await expect(run(p.fake, join(d, 'ana.token'))).rejects.toThrow();
      expect(readdirSync(d)).toEqual([]);
      expect(p.revoked).toEqual(revoked);
    }
  });
});
