import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';
import type { AgentInfo } from '../../shared/types';
import { PaperclipActions } from '../sources/paperclip/actions';
import type { PaperclipTarget } from '../sources/paperclip/source';
import { actionRoute, TeamActions } from './actions';
import { parseAcl } from './acl';
import type { AuditEntry } from './audit';

const ORIGIN = 'https://office.example.com';
const ACL = parseAcl(
  JSON.stringify({
    users: {
      'adm@example.com': { accounts: { '*': 'admin' } },
      'op@example.com': { accounts: { 'paperclip-a': 'operator', 'paperclip-b': 'viewer' } },
      'ver@example.com': { accounts: ['paperclip-a'] },
    },
  }),
)!;

const TARGETS: Record<string, PaperclipTarget> = {
  'paperclip:a1': { companyId: 'ca', agentId: 'a1', account: 'paperclip-a', name: 'A', issueId: 'i1', runId: 'r1', paused: false },
  'paperclip:b1': { companyId: 'cb', agentId: 'b1', account: 'paperclip-b', name: 'B', issueId: 'i2', paused: false },
};
const APPROVALS: Record<string, { agentKey: string; type: string }> = {
  routine: { agentKey: 'paperclip:a1', type: 'request_board_approval' },
  hire: { agentKey: 'paperclip:a1', type: 'hire_agent' },
  odd: { agentKey: 'paperclip:a1', type: 'something_new' },
  other: { agentKey: 'paperclip:b1', type: 'request_board_approval' },
};

function setup(status = 200) {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  const audit: AuditEntry[] = [];
  let release: (() => void) | undefined;
  const state = { hold: false, assignee: 'a1' as string, at: 1_000_000 };
  const actions = new TeamActions({
    source: {
      target: (id) => TARGETS[id],
      approval: (id) => APPROVALS[id],
      issueAssignee: async () => state.assignee,
      poll: async () => undefined,
    },
    paperclip: new PaperclipActions(async (path, body) => {
      calls.push({ path, body: body as Record<string, unknown> });
      if (state.hold) await new Promise<void>((r) => (release = r));
      return { status, data: {} };
    }),
    acl: {
      accountsOf: (e) => ACL.users.get(e),
      roleOf: (e, a) => (a && ACL.roles.get(e)?.get(a)) || ACL.roles.get(e)?.get('*') || 'viewer',
    },
    audit: (e) => audit.push(e),
    origin: ORIGIN,
    now: () => state.at,
  });
  const run = (email: string, path: string, body: unknown, headers: Record<string, string> = {}) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      headers: { 'content-type': 'application/json', origin: ORIGIN, ...headers },
    }) as unknown as IncomingMessage;
    return actions.handle(req, actionRoute(path)!, email);
  };
  return { run, calls, audit, state, actions, release: () => release?.() };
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
    expect(t.audit).toHaveLength(cases.length);
  });

  it('operador decide o de rotina; admin decide contratação e controla', async () => {
    const t = setup();
    expect((await t.run('op@example.com', decide('routine'), { behavior: 'revise', message: 'ajuste' })).status).toBe(200);
    expect((await t.run('adm@example.com', decide('hire'), { behavior: 'allow' })).status).toBe(200);
    expect((await t.run('adm@example.com', '/api/team/agents/paperclip%3Aa1/cancel', {})).status).toBe(200);
    expect(t.calls.map((c) => c.path)).toEqual(['/approvals/routine/request-revision', '/approvals/hire/approve', '/heartbeat-runs/r1/cancel']);
    expect(t.calls[0].body.decisionNote).toContain('ajuste');
    expect(JSON.stringify(t.audit)).not.toContain('ajuste');
  });

  it('mensagem: um comentário só; reenvio no mesmo minuto repete chave e corpo, depois vira outro', async () => {
    const t = setup(201);
    const send = () => t.run('op@example.com', '/api/messages', { agentId: 'paperclip:a1', text: 'continue' });
    expect((await send()).status).toBe(201);
    await send();
    t.state.at += 61_000;
    await send();
    expect(t.calls.map((c) => c.path)).toEqual(['/issues/i1/comments', '/issues/i1/comments', '/issues/i1/comments']);
    expect(t.calls[1].body).toEqual(t.calls[0].body);
    expect(t.calls[2].body.clientRequestId).not.toBe(t.calls[0].body.clientRequestId);
    t.state.assignee = 'outro';
    expect((await send()).status).toBe(409);
    expect(t.calls).toHaveLength(3);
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
    expect(t.actions.decorate(hire, mine, 'op@example.com').permission).toBeUndefined();
    expect(t.actions.decorate(hire, mine, 'adm@example.com').permission).toBeDefined();
    expect(t.actions.decorate(hire, mine, 'op@example.com').team).toEqual({ role: 'operator', paused: false, running: true });
  });

  it('papel inválido no arquivo derruba o arquivo todo', () => {
    expect(parseAcl('{"users":{"a@example.com":{"accounts":{"paperclip-a":"dono"}}}}')).toBeUndefined();
  });
});
