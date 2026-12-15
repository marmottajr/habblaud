// Modo equipe: JWT do Access, ACL, filtro por usuário (com dados-canário), identidade do OpenBot, configuração e a
// porta (origem, método, JWT, ACL, allowlist, transmissão revogável).
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, utimesSync, writeFileSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentInfo, FeedItem, Notice, OfficeSnapshot } from '../../shared/types';
import { AccessVerifier, parseJwks } from './access-jwt';
import { AclFile, parseAcl } from './acl';
import { parseTeamConfig } from './config';
import { filterFeed, filterNotice, filterSnapshot } from './filter';
import { TeamHttp } from './http';
import { OpenBotIdentity, parseAgentsHeading } from './identity';

const TEAM = 'equipe.cloudflareaccess.com';
const AUD = 'aud-teste';
const NOW = 1_800_000_000_000;

function keypair(): { pub: KeyObject; priv: KeyObject; jwks: string } {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  return { pub: publicKey, priv: privateKey, jwks: JSON.stringify({ keys: [{ ...jwk, kid: 'k1', alg: 'RS256' }] }) };
}
const KP = keypair();

function b64(o: unknown): string {
  return Buffer.from(JSON.stringify(o)).toString('base64url');
}

function token(payload: Record<string, unknown> = {}, header: Record<string, unknown> = {}, priv = KP.priv): string {
  const h = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT', ...header });
  const p = b64({ iss: `https://${TEAM}`, aud: [AUD], email: 'Ana@Example.com', exp: NOW / 1000 + 600, nbf: NOW / 1000 - 10, type: 'app', ...payload });
  const sig = sign('RSA-SHA256', Buffer.from(`${h}.${p}`), priv).toString('base64url');
  return `${h}.${p}.${sig}`;
}

function verifier(fetchCerts: (url: string) => Promise<string> = async () => KP.jwks, now = () => NOW) {
  return new AccessVerifier({ teamDomain: TEAM, aud: AUD, now, fetchCerts });
}

describe('AccessVerifier', () => {
  it('aceita um token válido e devolve o email em minúsculas', async () => {
    const r = await verifier().verify(token());
    expect(r).toEqual({ ok: true, identity: { email: 'ana@example.com', exp: NOW / 1000 + 600 } });
  });

  it.each([
    ['sem token', undefined],
    ['malformado', 'a.b'],
    ['aud errado', token({ aud: ['outra'] })],
    ['iss errado', token({ iss: 'https://outro.cloudflareaccess.com' })],
    ['vencido', token({ exp: NOW / 1000 - 120 })],
    ['nbf no futuro', token({ nbf: NOW / 1000 + 120 })],
    ['exp não numérico', token({ exp: 'amanhã' })],
    ['sem email', token({ email: undefined })],
    ['tipo errado', token({ type: 'org' })],
    ['alg none', token({}, { alg: 'none' })],
    ['kid desconhecido', token({}, { kid: 'k9' })],
    ['assinatura de outra chave', token({}, {}, keypair().priv)],
  ])('recusa: %s', async (_name, t) => {
    const r = await verifier().verify(t as string | undefined);
    expect(r.ok).toBe(false);
  });

  it('recusa payload alterado depois de assinado', async () => {
    const [h, , s] = token().split('.');
    const forged = `${h}.${b64({ iss: `https://${TEAM}`, aud: [AUD], email: 'chefe@example.com', exp: NOW / 1000 + 600 })}.${s}`;
    expect((await verifier().verify(forged)).ok).toBe(false);
  });

  it('JWKS fora do ar com cache vazio = recusa; resposta ruim não apaga o cache bom', async () => {
    const down = verifier(async () => {
      throw new Error('fora do ar');
    });
    expect((await down.verify(token())).ok).toBe(false);

    let clock = NOW;
    let body = KP.jwks;
    const v = verifier(async () => body, () => clock);
    expect((await v.verify(token())).ok).toBe(true);
    body = 'lixo';
    clock += 2 * 60 * 60_000;
    const t = token({ exp: clock / 1000 + 600, nbf: clock / 1000 });
    expect((await v.verify(t)).ok).toBe(true);
  });

  it('kid desconhecido busca de novo no máximo uma vez por minuto', async () => {
    let calls = 0;
    const v = verifier(async () => {
      calls++;
      return KP.jwks;
    });
    await v.verify(token());
    await v.verify(token({}, { kid: 'x1' }));
    await v.verify(token({}, { kid: 'x2' }));
    expect(calls).toBe(1);
  });

  it('parseJwks ignora o que não é RSA e devolve undefined sem chave útil', () => {
    expect(parseJwks('{"keys":[{"kty":"EC","kid":"e"}]}')).toBeUndefined();
    expect(parseJwks('nada')).toBeUndefined();
    expect(parseJwks(KP.jwks)?.has('k1')).toBe(true);
  });
});

describe('ACL', () => {
  it('lê emails (minúsculos) com "*" ou lista', () => {
    const acl = parseAcl('{"users":{"Ana@Example.com":{"accounts":"*"},"bia@example.com":{"accounts":["paperclip"]}}}');
    expect(acl?.users.get('ana@example.com')).toBe('*');
    expect([...(acl?.users.get('bia@example.com') as Set<string>)]).toEqual(['paperclip']);
  });

  it('setor da pessoa ("sector"): lido aparado; vazio ou não texto invalida', () => {
    const acl = parseAcl('{"users":{"ana@example.com":{"accounts":"*","sector":" Vendas "},"bia@example.com":{"accounts":"*"}}}');
    expect([...(acl?.sectors ?? [])]).toEqual([['ana@example.com', 'Vendas']]);
    expect(parseAcl('{"users":{"a@b.c":{"accounts":"*","sector":""}}}')).toBeUndefined();
    expect(parseAcl('{"users":{"a@b.c":{"accounts":"*","sector":1}}}')).toBeUndefined();
  });

  it.each(['', '{}', '{"users":[]}', '{"users":{"sememail":{"accounts":"*"}}}', '{"users":{"a@b.c":{"accounts":"tudo"}}}', '{"users":{"a@b.c":{"accounts":[1]}}}'])(
    'formato inválido = undefined: %s',
    (text) => expect(parseAcl(text)).toBeUndefined(),
  );

  it('arquivo ausente ou inválido = ninguém; recarrega quando muda', () => {
    const dir = mkdtempSync(join(tmpdir(), 'acl-'));
    const file = join(dir, 'acl.json');
    let clock = NOW;
    const warns: string[] = [];
    const acl = new AclFile(file, (m) => warns.push(m), () => clock);
    expect(acl.accountsOf('ana@example.com')).toBeUndefined();
    writeFileSync(file, '{"users":{"ana@example.com":{"accounts":"*"}}}');
    clock += 2_000;
    expect(acl.accountsOf('ANA@example.com')).toBe('*');
    writeFileSync(file, '{quebrado');
    utimesSync(file, new Date(clock + 5_000), new Date(clock + 5_000));
    clock += 2_000;
    expect(acl.accountsOf('ana@example.com')).toBeUndefined();
    expect(warns.length).toBe(2);
  });
});

function agentOf(id: string, account: string, roomId: string): AgentInfo {
  return {
    id,
    kind: 'main',
    roomId,
    name: `Nome-${id}`,
    look: 'f',
    role: 'Agente principal',
    sessionId: id,
    account,
    status: 'working',
    recent: [],
    tasks: [],
    startedAt: 0,
    lastEventAt: 0,
    statusSince: 0,
    stats: {} as unknown as AgentInfo['stats'],
    seed: 1,
  };
}

function snapshot(): OfficeSnapshot {
  return {
    rev: 7,
    serverTime: NOW,
    rooms: [
      { id: '/paperclip/c1', name: 'Empresa', path: '/paperclip/c1', slot: 0, seed: 1, createdAt: 0, effect: { kind: 'CANARIO-EFEITO' } as never },
      { id: '/srv/CANARIO-SALA', name: 'CANARIO-SALA', path: '/srv/CANARIO-SALA', slot: 1, seed: 2, createdAt: 0 },
      { id: '/vazia', name: 'CANARIO-VAZIA', path: '/vazia', slot: 2, seed: 3, createdAt: 0 },
    ],
    agents: [
      { ...agentOf('p1', 'paperclip', '/paperclip/c1'), canMessage: true },
      { ...agentOf('o1', '.claude-openbot', '/srv/CANARIO-SALA'), title: 'CANARIO-TITULO' },
    ],
    accounts: [
      { id: 'paperclip', short: 'P', name: 'Paperclip', color: '#fff', configDir: 'x', sessions: 1, usageStatus: 'ok', email: 'CANARIO@example.com' },
      { id: '.claude-openbot', short: 'O', name: 'CANARIO-CONTA', color: '#000', configDir: '/srv/CANARIO', sessions: 1, usageStatus: 'ok' },
    ],
    meta: {
      demo: false,
      sources: [{ label: 'CANARIO-FONTE', provider: 'claude', path: '/srv/CANARIO', sessions: 1, ok: true }],
      startedAt: 1,
      version: '1.0.9',
      terminal: true,
      messages: true,
    },
  } as OfficeSnapshot;
}

describe('filtro por usuário', () => {
  it('usuário só do Paperclip não recebe nada do OpenBot (JSON inteiro sem canário)', () => {
    const out = filterSnapshot(snapshot(), new Set(['paperclip']));
    const text = JSON.stringify(out);
    expect(text).not.toContain('CANARIO');
    expect(out.agents.map((a) => a.id)).toEqual(['p1']);
    expect(out.rooms.map((r) => r.id)).toEqual(['/paperclip/c1']);
    expect(out.agents[0].canMessage).toBeUndefined();
    expect(out.meta).toEqual({ demo: false, sources: [], startedAt: 1, version: '1.0.9' });
  });

  it('"*" vê todos os agentes, mas nunca salas vazias, emails ou fontes', () => {
    const out = filterSnapshot(snapshot(), '*');
    expect(out.agents).toHaveLength(2);
    const text = JSON.stringify(out);
    expect(text).not.toContain('CANARIO-VAZIA');
    expect(text).not.toContain('CANARIO@example.com');
    expect(text).not.toContain('CANARIO-FONTE');
  });

  it('feed sem conta ou de conta não liberada não sai; aviso só de agente visível', () => {
    const item = (account?: string): FeedItem => ({ id: 'f', agentId: 'o1', roomId: 'r', agentName: 'n', roomName: 'r', account, activity: { id: 'a', kind: 'read', icon: 'x', text: 't', at: 0 } });
    expect(filterFeed([item('paperclip'), item('.claude-openbot'), item(undefined)], new Set(['paperclip']))).toHaveLength(1);
    const n: Notice = { id: 'n', level: 'info', text: 'chegou', agentId: 'o1', at: 0 };
    expect(filterNotice(n, new Set(['p1']))).toBeUndefined();
    expect(filterNotice({ ...n, agentId: undefined }, new Set(['o1']))).toBeUndefined();
    expect(filterNotice(n, new Set(['o1']))?.text).toBe('chegou');
  });
});

describe('identidade do OpenBot', () => {
  it('lê "# Nome — cargo" e recusa o resto', () => {
    expect(parseAgentsHeading('# QA — Qualidade e validação')).toEqual({ name: 'QA', role: 'Qualidade e validação' });
    expect(parseAgentsHeading('# PR e CI 3 — PR e CI da equipe 3')).toEqual({ name: 'PR e CI 3', role: 'PR e CI da equipe 3' });
    expect(parseAgentsHeading('Sem título')).toBeUndefined();
    expect(parseAgentsHeading(`# ${'x'.repeat(100)} — y`)?.name).toHaveLength(40);
  });

  it('acha o AGENTS.md pelo nome da pasta da sessão; pasta fora do padrão = nada', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ob-'));
    mkdirSync(join(dir, 'agent-0ee73f15-a704-4535-ae2e-bc75c9fc1d53'));
    writeFileSync(join(dir, 'agent-0ee73f15-a704-4535-ae2e-bc75c9fc1d53', 'AGENTS.md'), '# Revisão — revisão de código\n\ncorpo');
    const id = new OpenBotIdentity(dir);
    expect(id.resolve('/var/lib/openbot/OpenBot/Agents/agent-0ee73f15-a704-4535-ae2e-bc75c9fc1d53/')).toEqual({ name: 'Revisão', role: 'revisão de código' });
    expect(id.resolve('/home/x/projeto')).toBeUndefined();
    expect(id.resolve('/x/agent-0ee73f15-0000-0000-0000-000000000000')).toBeUndefined();
  });
});

describe('configuração', () => {
  const base = { HABBLAUD_TEAM: '1', HABBLAUD_TEAM_ACCESS_TEAM: TEAM, HABBLAUD_TEAM_ACCESS_AUD: AUD, HABBLAUD_TEAM_ACL: '/x/acl.json', HABBLAUD_TEAM_PEERS: '192.0.2.2' };
  const pre = { host: '127.0.0.1', remote: false, world: false, external: false };

  it('desligado sem HABBLAUD_TEAM', () => expect(parseTeamConfig({}, pre)).toEqual({}));
  it('liga com o mínimo', () => expect(parseTeamConfig(base, pre).config?.allowedPeers.has('192.0.2.2')).toBe(true));
  it.each([
    ['sem AUD', { ...base, HABBLAUD_TEAM_ACCESS_AUD: '' }, pre],
    ['sem peers', { ...base, HABBLAUD_TEAM_PEERS: 'nada' }, pre],
    ['time fora do domínio do Access', { ...base, HABBLAUD_TEAM_ACCESS_TEAM: 'evil.example.com' }, pre],
    ['porta principal exposta', base, { ...pre, host: '0.0.0.0' }],
    ['World ligado', base, { ...pre, world: true }],
    ['remoto ligado', base, { ...pre, remote: true }],
    ['externos ligados', base, { ...pre, external: true }],
    ['Paperclip sem chave', { ...base, HABBLAUD_PAPERCLIP_URL: 'http://127.0.0.1:3100' }, pre],
  ])('erro: %s', (_n, env, p) => expect(parseTeamConfig(env, p).error).toBeTruthy());
});

describe('porta do modo equipe', () => {
  let servers: http.Server[] = [];
  afterEach(() => {
    for (const s of servers) s.close();
    servers = [];
  });

  async function start(opts: { peers?: string[]; acl?: Record<string, '*' | Set<string>>; now?: () => number } = {}) {
    const acl = opts.acl ?? { 'ana@example.com': new Set(['paperclip']) };
    const th = new TeamHttp({
      verifier: verifier(),
      acl: { accountsOf: (e: string) => acl[e] },
      allowedPeers: new Set(opts.peers ?? ['127.0.0.1']),
      snapshot: snapshot,
      recentFeed: () => [],
      detail: (id) => {
        const a = snapshot().agents.find((x) => x.id === id);
        return a ? { agent: a, history: [] } : undefined;
      },
      serveStatic: (_req, res) => res.end('cliente'),
      warn: () => {},
      now: opts.now,
    });
    const srv = http.createServer((req, res) => void th.handle(req, res, new URL(req.url ?? '/', 'http://x')));
    servers.push(srv);
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    const port = (srv.address() as AddressInfo).port;
    const get = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${port}${path}`, init);
    return { th, get, acl };
  }
  const auth = () => ({ headers: { 'Cf-Access-Jwt-Assertion': token() } });

  it('origem fora da lista = 403', async () => {
    const { get } = await start({ peers: ['192.0.2.2'] });
    expect((await get('/api/snapshot', auth())).status).toBe(403);
  });

  it('sem JWT = 401 sem dado; JWT sem regra = 403', async () => {
    const { get } = await start({ acl: {} });
    const r = await get('/api/snapshot');
    expect(r.status).toBe(401);
    expect(await r.text()).not.toContain('Nome-');
    expect((await get('/api/snapshot', auth())).status).toBe(403);
  });

  it('só GET; rota fora da lista = 404', async () => {
    const { get } = await start();
    expect((await get('/api/messages', { ...auth(), method: 'POST' })).status).toBe(405);
    expect((await get('/api/remote/logout', { method: 'POST' })).status).toBe(200);
    const login = await get('/login', { redirect: 'manual' });
    expect([login.status, login.headers.get('location')]).toEqual([302, '/cdn-cgi/access/logout']);
    expect((await get('/api/snapshot', { ...auth(), method: 'HEAD' })).status).toBe(405);
    for (const p of ['/api/stats', '/api/timeline/days', '/api/sessions/x', '/api/pty', '/api/permissions', '/api/world', '/api/projects']) {
      expect((await get(p, auth())).status, p).toBe(404);
    }
  });

  it('snapshot e detalhe filtrados; access tudo desligado', async () => {
    const { get } = await start();
    const snap = (await (await get('/api/snapshot', auth())).json()) as OfficeSnapshot;
    expect(snap.agents.map((a) => a.id)).toEqual(['p1']);
    expect((await get('/api/agents/o1', auth())).status).toBe(404);
    expect((await get('/api/agents/p1', auth())).status).toBe(200);
    const access = await (await get('/api/access', auth())).json();
    // Só `remote` e o aviso de modo equipe; nenhuma ação.
    expect(Object.keys(access).filter((k) => access[k] === true).sort()).toEqual(['remote', 'team']);
    expect((await get('/', auth())).status).toBe(200);
  });

  it('transmissão: recorte por usuário e corte quando perde o acesso', async () => {
    const { th, get, acl } = await start();
    const res = await get('/api/stream', auth());
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain('Nome-p1');
    expect(first).not.toContain('CANARIO');
    expect(th.size).toBe(1);
    delete acl['ana@example.com'];
    th.pushSnapshot(snapshot());
    expect(th.size).toBe(0);
    await reader.cancel();
  });

  it('transmissão fecha no exp do token', async () => {
    let clock = NOW;
    const { th, get } = await start({ now: () => clock });
    const res = await get('/api/stream', auth());
    await res.body!.getReader().read();
    clock += 11 * 60_000;
    th.recheck();
    expect(th.size).toBe(0);
  });
});

describe('registro sincronizado parado', () => {
  it('maxAgeMs ignora registro velho', async () => {
    const { RegistryReader } = await import('../sources/registry');
    const dir = mkdtempSync(join(tmpdir(), 'reg-'));
    mkdirSync(join(dir, 'sessions'));
    const f = join(dir, 'sessions', '123.json');
    writeFileSync(f, JSON.stringify({ pid: 123, sessionId: 's', cwd: '/x' }));
    const r = new RegistryReader(dir, { checkPid: false, maxAgeMs: 60_000 });
    expect(r.poll().entries).toHaveLength(1);
    const old = new Date(Date.now() - 120_000);
    utimesSync(f, old, old);
    expect(r.poll().entries).toHaveLength(0);
  });
});

describe('configuração das ações', () => {
  const env = {
    HABBLAUD_TEAM: '1', HABBLAUD_TEAM_ACCESS_TEAM: 'time.cloudflareaccess.com', HABBLAUD_TEAM_ACCESS_AUD: 'aud', HABBLAUD_TEAM_ACL: '/x', HABBLAUD_TEAM_PEERS: '192.0.2.2',
    HABBLAUD_PAPERCLIP_URL: 'http://127.0.0.1:3100', HABBLAUD_PAPERCLIP_TOKEN_FILE: '/r', HABBLAUD_PAPERCLIP_ACTIONS: '1',
  };
  const pre = { host: '127.0.0.1', remote: false, world: false, external: false };
  const parse = (extra: Record<string, string>) => parseTeamConfig({ ...env, ...extra }, pre, () => 'chave');
  it('sem HABBLAUD_TEAM_ORIGIN (https) o servidor não sobe', () => {
    expect(parse({}).error).toBeTruthy();
    expect(parse({ HABBLAUD_TEAM_ORIGIN: 'http://office.example.com' }).error).toBeTruthy();
    expect(parse({ HABBLAUD_TEAM_ORIGIN: 'https://office.example.com/' }).config?.actions).toEqual({ origin: 'https://office.example.com' });
  });
});
