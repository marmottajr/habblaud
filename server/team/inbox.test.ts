import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { InboxDetail, InboxList } from '../../shared/types';
import { parseAcl } from './acl';
import type { AuditEntry } from './audit';
import { answersFor, inboxRoute, taskLink, TeamInbox, type InboxVerb } from './inbox';

const ORIGIN = 'https://office.example.com';
const ACL = parseAcl(
  JSON.stringify({
    users: {
      'ana@example.com': { accounts: { c1: 'operator' }, paperclipKey: '/keys/ana' },
      'vera@example.com': { accounts: { c1: 'viewer' }, paperclipKey: '/keys/vera' },
      'sem@example.com': { accounts: { c1: 'operator' } },
      'fora@example.com': { accounts: { c2: 'operator' }, paperclipKey: '/keys/fora' },
    },
  }),
)!;

const item = (sourceKind: string, id: string, userId: string, subjectKind = 'issue') => ({
  sourceKind,
  activityAt: '2026-01-02T03:04:05.000Z',
  audience: { kind: 'user', userId },
  subject: { kind: subjectKind, id, title: `título ${id}`, identifier: 'T-1', href: '/T/issues/T-1', metadata: { createdByAgentId: 'a1' } },
  relatedIssue: subjectKind === 'interaction' ? { kind: 'issue', id: 'i2', title: 'tarefa' } : null,
});

function setup() {
  const writes: Array<{ key: string; method: string; path: string; body: unknown }> = [];
  const audit: AuditEntry[] = [];
  const state = { supersede: false, issue: { status: 'in_review', assigneeUserId: 'u-ana', assigneeAgentId: null, updatedAt: 't1', description: 'Bearer abcdef123456' } as Record<string, unknown>, reply: 200 };
  const inbox = new TeamInbox({
    source: { companies: () => [{ companyId: 'co', account: 'c1' }, { companyId: 'outra', account: 'c1' }], agentName: (id) => (id === 'a1' ? 'Ada' : undefined) },
    paperclip: (file) => async (method, path, body) => {
      const key = file.split('/').pop()!;
      const ok = (data: unknown) => ({ status: 200, data });
      if (method !== 'GET') {
        writes.push({ key, method, path, body });
        return { status: state.reply, data: {} };
      }
      if (path === '/cli-auth/me') return ok({ user: { id: `u-${key}` }, companyIds: ['co'] });
      if (path.includes('/attention')) return ok({ items: [item('review', 'i1', `u-${key}`), item('review', 'i9', 'u-outro'), item('approval', 'p1', `u-${key}`), item('issue_thread_interaction', 'q1', `u-${key}`, 'interaction')] });
      if (path.endsWith('/comments')) return ok([{ id: 'm1', authorAgentId: 'a1', body: 'pronto', createdAt: '2026-01-02T03:00:00.000Z' }]);
      if (path.endsWith('/interactions')) return ok([{ id: 'q1', kind: 'ask_user_questions', status: 'pending', payload: { supersedeOnUserComment: state.supersede, questions: [{ id: 'q', prompt: 'Qual?', selectionMode: 'single', required: true, options: [{ id: 'o1', label: 'um' }] }] } }]);
      return ok(path.endsWith('/i2') ? { status: 'blocked', assigneeAgentId: 'a1', updatedAt: 't1' } : state.issue);
    },
    acl: {
      accountsOf: (e) => ACL.users.get(e),
      roleOf: (e, a) => (a && ACL.roles.get(e)?.get(a)) || 'viewer',
      keyFile: (e) => ACL.keys.get(e),
    },
    audit: (e) => audit.push(e) > 0,
    origin: ORIGIN,
    publicUrl: 'https://paperclip.example.com',
  });
  const list = async (email: string) => (await inbox.list(email)).body as InboxList;
  const open = async (email: string, i = 0) => (await inbox.detail(email, (await list(email)).items[i].ref)).body as InboxDetail;
  const act = (email: string, ref: string, verb: InboxVerb, body: unknown, origin = ORIGIN) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json', origin } }) as unknown as IncomingMessage;
    return inbox.act(req, ref, verb, email);
  };
  return { inbox, list, open, act, writes, audit, state };
}

describe('pendências de cada pessoa', () => {
  it('mostra só as dela, sem aprovações, e nada para conta fora da ACL ou sem chave', async () => {
    const t = setup();
    const mine = await t.list('ana@example.com');
    expect(mine.linked).toBe(true);
    expect(mine.items.map((i) => i.kind)).toEqual(['review', 'question']);
    expect(await t.list('sem@example.com')).toMatchObject({ linked: false, items: [] });
    expect((await t.list('fora@example.com')).items).toEqual([]);
    const ref = mine.items[0].ref;
    expect((await t.inbox.detail('fora@example.com', ref)).status).toBe(404);
  });

  it('mascara segredo, monta o link e não oferece ação a quem só vê', async () => {
    const t = setup();
    const d = await t.open('ana@example.com');
    expect(d).toMatchObject({ description: 'Bearer ***', approve: true, changes: 'Ada', comment: 'silent', href: 'https://paperclip.example.com/T/issues/T-1' });
    const v = await t.open('vera@example.com');
    expect([v.approve, v.changes, v.comment]).toEqual([undefined, undefined, undefined]);
    expect((await t.act('vera@example.com', v.ref, 'approve', { rev: v.rev })).status).toBe(403);
    expect(t.writes).toEqual([]);
  });

  it('cada ação chama o Paperclip com a chave da pessoa, sem o texto no registro', async () => {
    const t = setup();
    const d = await t.open('ana@example.com');
    expect((await t.act('ana@example.com', d.ref, 'approve', { rev: d.rev })).status).toBe(200);
    expect((await t.act('ana@example.com', d.ref, 'changes', { rev: d.rev, text: 'refaça' })).status).toBe(200);
    expect((await t.act('ana@example.com', d.ref, 'comment', { rev: d.rev, text: 'oi', draft: 'r1' })).status).toBe(200);
    const q = await t.open('ana@example.com', 1);
    expect(q.comment).toBe('reopens');
    expect((await t.act('ana@example.com', q.ref, 'answer', { rev: q.rev, answers: [{ questionId: 'q', optionIds: ['o1'] }] })).status).toBe(200);
    expect(t.writes.map((w) => [w.key, w.method, w.path])).toEqual([
      ['ana', 'PATCH', '/issues/i1'],
      ['ana', 'PATCH', '/issues/i1'],
      ['ana', 'POST', '/issues/i1/comments'],
      ['ana', 'POST', '/issues/i2/interactions/q1/respond'],
    ]);
    expect(t.writes[0].body).toEqual({ status: 'done' });
    // O reenvio do mesmo rascunho depois de o estado mudar é o mesmo comentário.
    t.state.issue = { ...t.state.issue, updatedAt: 't9' };
    const again = await t.open('ana@example.com');
    expect((await t.act('ana@example.com', again.ref, 'comment', { rev: again.rev, text: 'oi', draft: 'r1' })).status).toBe(200);
    const ids = t.writes.filter((w) => w.path === '/issues/i1/comments').map((w) => (w.body as { clientRequestId: string }).clientRequestId);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
    t.writes.pop();
    expect(t.writes[1].body).toMatchObject({ status: 'todo', assigneeAgentId: 'a1', assigneeUserId: null });
    expect(JSON.stringify(t.audit)).not.toContain('refaça');
  });

  it('recusa origem de fora, estado velho e revisão por política com comentário', async () => {
    const t = setup();
    const d = await t.open('ana@example.com');
    expect((await t.act('ana@example.com', d.ref, 'approve', { rev: d.rev }, 'https://evil.example.com')).status).toBe(403);
    t.state.issue = { ...t.state.issue, updatedAt: 't2' };
    expect((await t.act('ana@example.com', d.ref, 'approve', { rev: d.rev })).status).toBe(409);
    t.state.issue = { ...t.state.issue, executionState: { status: 'pending', returnAssignee: { agentId: 'a1' } } };
    const p = await t.open('ana@example.com');
    expect(p.comment).toBeUndefined();
    expect((await t.act('ana@example.com', p.ref, 'comment', { rev: p.rev, text: 'decision: approved', draft: 'r2' })).status).toBe(409);
    expect((await t.act('ana@example.com', p.ref, 'changes', { rev: p.rev, text: 'não' })).status).toBe(200);
    expect(t.writes).toEqual([{ key: 'ana', method: 'PATCH', path: '/issues/i1', body: expect.objectContaining({ status: 'in_progress' }) }]);
    t.state.reply = 403;
    expect((await t.act('ana@example.com', p.ref, 'approve', { rev: p.rev })).status).toBe(403);
  });

  it('não oferece comentário quando ele cancelaria uma pergunta pendente', async () => {
    const t = setup();
    t.state.supersede = true;
    const q = await t.open('ana@example.com', 1);
    expect(q.comment).toBeUndefined();
    expect(q.questions).toHaveLength(1);
    expect((await t.act('ana@example.com', q.ref, 'comment', { rev: q.rev, text: 'oi', draft: 'r' })).status).toBe(409);
    expect(t.writes).toEqual([]);
  });

  it('rotas, link e respostas', () => {
    expect(inboxRoute('/api/team/inbox')).toEqual({ ref: undefined, verb: undefined });
    expect(inboxRoute('/api/team/inbox/0123456789abcdef/approve')).toEqual({ ref: '0123456789abcdef', verb: 'approve' });
    expect(inboxRoute('/api/team/inbox/../x')).toBeUndefined();
    for (const bad of ['//evil.example.com/x', '/\\evil.example.com', 'https://evil.example.com', '/a\nb']) expect(taskLink('https://paperclip.example.com', bad)).toBeUndefined();
    const q = [{ id: 'q', prompt: 'p', multi: false, required: true, allowOther: false, options: [{ id: 'a', label: 'a' }, { id: 'b', label: 'b' }] }];
    expect(answersFor(q, [{ questionId: 'q', optionIds: ['a', 'b'] }])).toBeUndefined();
    expect(answersFor(q, [{ questionId: 'q', optionIds: ['z'] }])).toBeUndefined();
    expect(answersFor(q, [])).toBeUndefined();
    expect(answersFor(q, [{ questionId: 'q', optionIds: ['b'] }])).toEqual([{ questionId: 'q', optionIds: ['b'] }]);
  });
});
