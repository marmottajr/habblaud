import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import type { AgentInfo } from '../../shared/types';
import { PaperclipActions } from '../sources/paperclip/actions';
import type { PaperclipTarget } from '../sources/paperclip/source';
import { actionRoute, TeamActions } from './actions';
import { parseAcl, roleIn } from './acl';
import type { AuditEntry } from './audit';

const ORIGIN = 'https://office.example.com';
const ACL = parseAcl(
  JSON.stringify({
    users: {
      'adm@example.com': { accounts: { '*': 'admin' } },
      'op@example.com': { accounts: { 'paperclip-a': 'operator', 'paperclip-b': 'viewer' } },
      'ver@example.com': { accounts: ['paperclip-a'] },
      'setor@example.com': { accounts: { '*': 'admin' }, agents: ['b'] },
    },
  }),
)!;

const TARGETS: Record<string, PaperclipTarget> = {
  'paperclip:a1': { companyId: 'ca', agentId: 'a1', account: 'paperclip-a', name: 'A', issueId: 'i1', runId: 'r1', paused: false },
  'paperclip:b1': { companyId: 'cb', agentId: 'b1', account: 'paperclip-b', name: 'B', issueId: 'i2', paused: false },
  'person:u1': { companyId: 'ca', agentId: '', account: 'paperclip-a', name: 'Carla', paused: false, userId: 'u1' },
};
const APPROVALS: Record<string, { agentKey: string; type: string }> = {
  routine: { agentKey: 'paperclip:a1', type: 'request_board_approval' },
  hire: { agentKey: 'paperclip:a1', type: 'hire_agent' },
  odd: { agentKey: 'paperclip:a1', type: 'something_new' },
  other: { agentKey: 'paperclip:b1', type: 'request_board_approval' },
};

function setup(status = 200) {
  const calls: Array<{ path: string; body: Record<string, unknown>; keyFile: string }> = [];
  const audit: AuditEntry[] = [];
  let release: (() => void) | undefined;
  const state = { hold: false, assignee: 'a1' as string, issue: 'i1' as string, at: 1_000_000, reply: status, data: {} as unknown, auditOk: true, keys: {} as Record<string, string | undefined> };
  const actions = new TeamActions({
    source: {
      target: (id) => TARGETS[id],
      approval: (id) => APPROVALS[id],
      issueAssignee: async () => state.assignee,
      currentIssue: async (_c, agentId) => (agentId === 'a1' ? state.issue : 'i2'),
      pendingFor: (id) => Object.entries(APPROVALS).filter(([k, v]) => v.agentKey === id && k !== 'odd').sort(([a]) => (a === 'hire' ? -1 : 1)).map(([k]) => ({ id: k }) as never),
      poll: async () => undefined,
    },
    paperclip: (keyFile) => keyFile === '/keys/broken' ? undefined : new PaperclipActions(async (path, body) => {
      calls.push({ path, body: body as Record<string, unknown>, keyFile });
      if (state.hold) await new Promise<void>((r) => (release = r));
      return { status: state.reply, data: state.data };
    }),
    acl: {
      accountsOf: (e) => ACL.users.get(e),
      roleOf: (e, a, n) => roleIn(ACL, e, a, n),
      canOperate: (e) => [...(ACL.roles.get(e)?.values() ?? [])].some((r) => r !== 'viewer'),
      keyFile: (e) => (e in state.keys ? state.keys[e] : `/keys/${e}`),
    },
    audit: (e) => state.auditOk && audit.push(e) > 0,
    origin: ORIGIN,
    now: () => state.at,
  });
  const run = (email: string, path: string, body: unknown, headers: Record<string, string> = {}) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers },
    }) as unknown as IncomingMessage;
    return actions.handle(req, actionRoute(path)!, email);
  };
  const team = () => actions.decorate({ id: 'paperclip:a1' } as unknown as AgentInfo, { id: 'paperclip:a1' } as unknown as AgentInfo, 'adm@example.com').team!;
  const message = (text: string, extra: Record<string, unknown> = {}) => ({ agentId: 'paperclip:a1', text, ref: 'r-1', task: team().task, ...extra });
  return { run, calls, audit, state, actions, team, message, release: () => release?.() };
}

const decide = (id: string) => `/api/permissions/${id}/decision`;

describe('ações do modo equipe', () => {
  it('recusa sem chamar o Paperclip', async () => {
    const t = setup();
    const cases: Array<[string, string, unknown, Record<string, string>?]> = [
      ['adm@example.com', '/api/messages', { agentId: 'paperclip:a1', text: 'oi' }, { origin: 'https://evil.example.com' }],
      ['adm@example.com', '/api/messages', { agentId: 'paperclip:a1', text: 'oi' }, { 'content-type': 'text/plain' }],
      ['adm@example.com', '/api/messages', { agentId: 'paperclip:a1', text: 'oi' }, { 'sec-fetch-site': 'same-site' }],
      ['ver@example.com', '/api/messages', { agentId: 'paperclip:a1', text: 'oi' }],
      ['ver@example.com', decide('routine'), { behavior: 'allow' }],
      ['op@example.com', '/api/messages', { agentId: 'paperclip:b1', text: 'oi' }],
      ['op@example.com', decide('other'), { behavior: 'allow' }],
      ['op@example.com', decide('hire'), { behavior: 'allow' }],
      ['op@example.com', decide('odd'), { behavior: 'allow' }],
      ['op@example.com', '/api/team/agents/paperclip%3Aa1/pause', {}],
      ['op@example.com', '/api/team/agents/paperclip%3Aa1/cancel', {}],
      ['adm@example.com', decide('gone'), { behavior: 'allow' }],
      ['adm@example.com', decide('routine'), { behavior: 'terminal' }],
    ];
    for (const [email, path, body, headers] of cases) expect((await t.run(email, path, body, headers)).status, `${email} ${path}`).toBeGreaterThanOrEqual(400);
    expect(t.calls).toEqual([]);
    expect(t.audit.filter((e) => e.result !== 'attempt')).toHaveLength(cases.length);
  });

  it('cada pessoa age com a própria chave; sem chave não age nem vê o que faria', async () => {
    const t = setup();
    await t.run('op@example.com', decide('routine'), { behavior: 'allow' });
    await t.run('adm@example.com', decide('hire'), { behavior: 'allow' });
    expect(t.calls.map((c) => c.keyFile)).toEqual(['/keys/op@example.com', '/keys/adm@example.com']);
    for (const file of [undefined, '/keys/broken']) {
      t.state.keys['op@example.com'] = file;
      expect((await t.run('op@example.com', decide('routine'), { behavior: 'allow' })).status).toBe(403);
    }
    expect(t.calls).toHaveLength(2);
    const bare = { id: 'paperclip:a1' } as unknown as AgentInfo;
    for (const file of [undefined, '/keys/broken']) {
      t.state.keys['op@example.com'] = file;
      expect(t.actions.decorate(bare, bare, 'op@example.com').team).toBeUndefined();
      expect(t.actions.canAct('op@example.com')).toBe(false);
    }
  });

  it('operador decide o de rotina; admin decide contratação e controla', async () => {
    const t = setup();
    expect((await t.run('op@example.com', decide('routine'), { behavior: 'revise', message: 'ajuste' })).status).toBe(200);
    expect((await t.run('adm@example.com', decide('hire'), { behavior: 'allow' })).status).toBe(200);
    expect((await t.run('adm@example.com', '/api/team/agents/paperclip%3Aa1/cancel', { run: 'outra' })).status).toBe(409);
    expect((await t.run('adm@example.com', '/api/team/agents/paperclip%3Aa1/cancel', { run: t.team().run })).status).toBe(200);
    expect(t.audit.find((e) => e.kind === 'decision' && e.result === 'ok')?.choice).toBe('request-revision');
    expect(t.calls.map((c) => c.path)).toEqual(['/approvals/routine/request-revision', '/approvals/hire/approve', '/heartbeat-runs/r1/cancel']);
    expect(t.calls[0].body.decisionNote).toContain('ajuste');
    expect(JSON.stringify(t.audit)).not.toContain('ajuste');
  });

  it('mensagem: o reenvio do mesmo rascunho é o mesmo comentário; rascunho novo é outro', async () => {
    const t = setup(201);
    const send = (extra: Record<string, unknown> = {}) => t.run('op@example.com', '/api/messages', t.message('continue', extra));
    expect((await send()).status).toBe(201);
    t.state.at += 61_000;
    await send();
    await send({ ref: 'r-2' });
    expect(t.calls[1].body).toEqual(t.calls[0].body);
    expect(t.calls[2].body.clientRequestId).not.toBe(t.calls[0].body.clientRequestId);
    expect(t.audit.at(-1)?.code).toBe(String(t.calls[2].body.clientRequestId).slice(0, 8));
    expect(await send({ task: 'de-outra' })).toMatchObject({ status: 409, body: { code: 'task-changed' } });
    expect((await send({ ref: '' })).status).toBe(400);
    expect(t.calls.map((c) => c.path)).toEqual(['/issues/i1/comments', '/issues/i1/comments', '/issues/i1/comments']);
  });

  it('mensagem recusada se a execução mudou de tarefa ou o responsável é outro', async () => {
    const t = setup(201);
    const send = () => t.run('op@example.com', '/api/messages', t.message('oi'));
    t.state.issue = 'i9';
    expect((await send()).status).toBe(409);
    t.state.issue = 'i1';
    t.state.assignee = 'outro';
    expect((await send()).status).toBe(409);
    expect(t.calls).toEqual([]);
  });

  it('sem registro não há ação', async () => {
    const t = setup();
    t.state.auditOk = false;
    expect((await t.run('adm@example.com', decide('routine'), { behavior: 'allow' })).status).toBe(503);
    expect(t.calls).toEqual([]);
  });

  it('decisão que o Paperclip não aplicou não é confirmada', async () => {
    const t = setup();
    t.state.data = { status: 'rejected' };
    expect((await t.run('adm@example.com', decide('routine'), { behavior: 'allow' })).status).toBe(409);
  });

  it('pessoa da equipe: só tarefa nova, atribuída a ela, de quem tem papel (a lista "agents" não limita)', async () => {
    const t = setup(201);
    const card = (email: string) => t.actions.decorate({ id: 'person:u1' } as unknown as AgentInfo, { id: 'person:u1' } as unknown as AgentInfo, email);
    expect(card('setor@example.com').team).toEqual({ role: 'admin', paused: false, running: false, person: true });
    expect(card('ver@example.com').team).toBeUndefined();
    expect(card('op@example.com').canMessage).toBeUndefined();
    expect((await t.run('ver@example.com', '/api/team/agents/person%3Au1/issues', { title: 'x' })).status).toBe(403);
    for (const kind of ['pause', 'cancel']) expect((await t.run('adm@example.com', `/api/team/agents/person%3Au1/${kind}`, {})).status).toBe(404);
    expect((await t.run('op@example.com', '/api/messages', { agentId: 'person:u1', text: 'oi', ref: 'r' })).status).toBe(404);
    expect(t.calls).toEqual([]);
    expect((await t.run('setor@example.com', '/api/team/agents/person%3Au1/issues', { title: 'Ligar para o cliente' })).status).toBe(201);
    expect(t.calls).toMatchObject([{ path: '/companies/ca/issues', body: { title: 'Ligar para o cliente', assigneeUserId: 'u1' }, keyFile: '/keys/setor@example.com' }]);
    expect(t.calls[0].body.assigneeAgentId).toBeUndefined();
  });

  it('tarefa sem resposta não é criada de novo', async () => {
    const t = setup(502);
    const create = () => t.run('op@example.com', '/api/team/agents/paperclip%3Aa1/issues', { title: 'x' });
    await create();
    t.state.reply = 201;
    expect((await create()).status).toBe(409);
    expect(t.calls).toHaveLength(1);
  });

  it('segunda ação igual em andamento é recusada', async () => {
    const t = setup();
    t.state.hold = true;
    const first = t.run('op@example.com', decide('routine'), { behavior: 'allow' });
    await new Promise((r) => setTimeout(r, 10));
    expect((await t.run('op@example.com', decide('routine'), { behavior: 'allow' })).status).toBe(409);
    t.release();
    expect((await first).status).toBe(200);
    expect(t.calls).toHaveLength(1);
  });

  it('o recorte só devolve pedido e caixa a quem tem papel para isso', () => {
    const t = setup();
    const hire = { id: 'paperclip:a1', permission: { id: 'hire' } } as unknown as AgentInfo;
    const mine = { id: 'paperclip:a1' } as unknown as AgentInfo;
    expect(t.actions.decorate(hire, mine, 'ver@example.com')).toEqual(mine);
    // Contratação na frente da fila: o operador vê a aprovação de rotina que vem depois.
    expect(t.actions.decorate(hire, mine, 'op@example.com').permission?.id).toBe('routine');
    expect(t.actions.decorate(hire, mine, 'adm@example.com').permission?.id).toBe('hire');
    expect(t.actions.decorate(hire, mine, 'op@example.com').team).toMatchObject({ role: 'operator', paused: false, running: true });
    expect(JSON.stringify(t.actions.decorate(hire, mine, 'op@example.com').team)).not.toContain('i1');
  });

  it('com a lista "agents", o papel só vale nos agentes dela', async () => {
    const t = setup();
    const card = (id: string) => t.actions.decorate({ id } as unknown as AgentInfo, { id } as unknown as AgentInfo, 'setor@example.com');
    expect(card('paperclip:a1').team).toBeUndefined();
    expect(card('paperclip:b1').team?.role).toBe('admin');
    expect((await t.run('setor@example.com', '/api/messages', { ...t.message('oi') })).status).toBe(403);
    expect((await t.run('setor@example.com', decide('routine'), { behavior: 'allow' })).status).toBe(403);
    expect((await t.run('setor@example.com', '/api/team/agents/paperclip%3Aa1/issues', { title: 'x' })).status).toBe(403);
    expect(t.calls).toEqual([]);
    expect((await t.run('setor@example.com', decide('other'), { behavior: 'allow' })).status).toBe(200);
    for (const agents of ['[]', '"b"', '[""]', '[1]']) expect(parseAcl(`{"users":{"a@example.com":{"accounts":"*","agents":${agents}}}}`)).toBeUndefined();
  });

  it('email repetido com outra caixa derruba o arquivo', () => {
    expect(parseAcl('{"users":{"A@example.com":{"accounts":{"*":"admin"}},"a@example.com":{"accounts":"*"}}}')).toBeUndefined();
  });

  it('papel inválido no arquivo derruba o arquivo todo', () => {
    expect(parseAcl('{"users":{"a@example.com":{"accounts":{"paperclip-a":"dono"}}}}')).toBeUndefined();
  });
});
