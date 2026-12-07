import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { afterEach, expect, it } from 'vitest';
import { AccountsService } from '../accounts/service';
import { keyProof, NONCE_HEADER, PROOF_HEADER } from '../codex/key';
import { createApiHandler } from '../http/app';
import { Hub } from '../http/sse';
import { NameStore } from '../model/names';
import { Office } from '../model/office';

let close: (() => Promise<void>) | undefined;
afterEach(async () => { await close?.(); close = undefined; });

it('requires a fresh signed nonce for Gemini events arriving through Docker gateway', async () => {
  const key = randomBytes(32);
  const applied: string[] = [];
  const accounts = new AccountsService({ dirs: [], home: '/tmp/habblaud-gemini-test', env: {}, onChange: () => {} });
  const office = new Office({
    names: new NameStore(null), version: 'test', startedAt: Date.now(),
    accounts: () => [], sources: () => [], accountName: () => undefined,
  });
  const hub = new Hub(office, { throttleMs: 10 });
  const api = createApiHandler({
    office, hub, accounts, sources: () => [], version: 'test', inDocker: true,
    codexHookKey: key,
    geminiLive: { applyHookEvent: (_account, event) => { applied.push(String(event.hook_event_name)); return true; } },
  });
  const server = http.createServer((req, res) => {
    Object.defineProperty(req.socket, 'remoteAddress', { value: '172.17.0.1' });
    if (!api(req, res, new URL(req.url ?? '/', 'http://localhost'))) res.writeHead(404).end();
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  close = () => new Promise((ok) => server.close(() => ok()));
  const port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}/api/gemini/events`;
  const body = JSON.stringify({ account: '.gemini', event: { hook_event_name: 'BeforeTool', session_id: 'session-1' } });
  const send = (headers: Record<string, string> = {}) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body });
  expect((await send()).status).toBe(403);
  const nonce = `${Date.now()}.${randomBytes(16).toString('hex')}`;
  const headers = { [NONCE_HEADER]: nonce, [PROOF_HEADER]: keyProof(key, 'hook', nonce) };
  const accepted = await send(headers);
  expect(accepted.status).toBe(200);
  expect(accepted.headers.get(PROOF_HEADER)).toBe(keyProof(key, 'server', nonce));
  expect((await send(headers)).status).toBe(403);
  expect(applied).toEqual(['BeforeTool']);
});
