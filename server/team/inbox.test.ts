import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { InboxDetail, InboxList } from '../../shared/types';
import { parseAcl } from './acl';
import { fileHeaders } from './inbox-files';
import type { AuditEntry } from './audit';
import { answersFor, inboxRoute, taskLink, TeamInbox, type InboxVerb } from './inbox';

const ORIGIN = 'https://office.example.com';
const ID_PNG = '11111111-1111-1111-1111-111111111111';
const ID_HTML = '22222222-2222-2222-2222-222222222222';
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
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
  const state = { supersede: false, issue: { status: 'in_review', assigneeUserId: 'u-ana', assigneeAgentId: null, updatedAt: 't1', description: 'Bearer abcdef123456' } as Record<string, unknown>, reply: 200, during: undefined as undefined | (() => void) };
  const inbox = new TeamInbox({
    source: { companies: () => [{ companyId: 'co', account: 'c1' }, { companyId: 'outra', account: 'c1' }], agentName: (id) => (id === 'a1' ? 'Ada' : undefined) },
    paperclip: (file) => {
      const key = file.split('/').pop()!;
      const call = async (method: string, path: string, body?: unknown) => {
      const ok = (data: unknown) => ({ status: 200, data });
      if (method !== 'GET') {
        writes.push({ key, method, path, body });
        return { status: state.reply, data: {} };
      }
      if (path === '/cli-auth/me') return ok({ user: { id: `u-${key}` }, companyIds: ['co'] });
      if (path.includes('/attention')) return ok({ items: [item('review', 'i1', `u-${key}`), item('review', 'i9', 'u-outro'), item('approval', 'p1', `u-${key}`), item('issue_thread_interaction', 'q1', `u-${key}`, 'interaction')] });
      if (path.endsWith('/attachments')) return ok([{ id: ID_PNG, originalFilename: 'arte.png', contentType: 'image/png', byteSize: 8 }]);
      if (path.endsWith('/comments')) return ok([{ id: 'm1', authorAgentId: 'a1', body: `pronto [relatório](/api/attachments/${ID_HTML}/content)`, createdAt: '2026-01-02T03:00:00.000Z' }]);
      if (path.endsWith('/interactions')) return ok([{ id: 'q1', kind: 'ask_user_questions', status: 'pending', payload: { supersedeOnUserComment: state.supersede, questions: [{ id: 'q', prompt: 'Qual?', selectionMode: 'single', required: true, options: [{ id: 'o1', label: 'um' }] }] } }]);
      return ok(path.endsWith('/i2') ? { status: 'blocked', assigneeAgentId: 'a1', updatedAt: 't1' } : state.issue);
    };
      const files = {
        download: async (id: string) => ({ status: 200, type: id === ID_HTML ? 'text/html' : 'image/png', bytes: PNG }),
        upload: async (_company: string, issueId: string, f: { name: string }) => (writes.push({ key, method: 'UPLOAD', path: issueId, body: f.name }), state.during?.(), { status: 201, id: 'novo' }),
      };
      return { call, files };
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

  it('lista os anexos, também os citados, e só baixa o que aparece no item da pessoa', async () => {
    const t = setup();
    const d = await t.open('ana@example.com');
    expect(d.files?.map((f) => [f.id, f.name, f.open])).toEqual([[ID_PNG, 'arte.png', true], [ID_HTML, 'relatório', false]]);
    expect(d.comments[0].body).toBe('pronto relatório');
    expect((await t.inbox.file('ana@example.com', d.ref, ID_PNG)).file?.bytes).toEqual(PNG);
    expect((await t.inbox.file('ana@example.com', d.ref, '33333333-3333-3333-3333-333333333333')).status).toBe(404);
    expect((await t.inbox.file('fora@example.com', d.ref, ID_PNG)).status).toBe(404);
    expect(inboxRoute(`/api/team/inbox/${d.ref}/files/${ID_PNG}`)?.file).toBe(ID_PNG);
  });

  it('nunca entrega como página o que não é o que diz ser', () => {
    expect(fileHeaders('a.png', 'image/png', PNG, false)).toMatchObject({ 'Content-Type': 'image/png', 'Content-Security-Policy': "sandbox; default-src 'none'" });
    for (const [type, bytes] of [['text/html', PNG], ['image/png', Buffer.from('<script>')], ['image/svg+xml', PNG]] as const) {
      expect(fileHeaders('x', type, bytes, false)['Content-Type']).toBe('application/octet-stream');
      expect(fileHeaders('x', type, bytes, false)['Content-Disposition']).toMatch(/^attachment/);
    }
    expect(fileHeaders('a"\r\n.png', 'image/png', PNG, true)['Content-Disposition']).toBe("attachment; filename*=UTF-8''a.png");
  });

  it('envia os arquivos antes do comentário, sem duplicar no reenvio, dentro dos limites', async () => {
    const t = setup();
    const d = await t.open('ana@example.com');
    const body = { rev: d.rev, draft: 'r', files: [{ name: '../nota.txt', type: 'text/plain', data: Buffer.from('oi').toString('base64') }] };
    expect((await t.act('ana@example.com', d.ref, 'comment', body)).status).toBe(200);
    expect((await t.act('ana@example.com', d.ref, 'comment', body)).status).toBe(200);
    expect(t.writes.map((w) => w.method)).toEqual(['UPLOAD', 'POST', 'POST']);
    expect(t.writes[0].body).toBe('nota.txt');
    expect(t.writes[1].body).toMatchObject({ attachmentIds: ['novo'], body: expect.stringContaining('Segue anexo.') });
    const many = Array.from({ length: 6 }, () => body.files[0]);
    expect((await t.act('ana@example.com', d.ref, 'comment', { ...body, files: many })).status).toBe(400);
    const v = await t.open('vera@example.com');
    expect((await t.act('vera@example.com', v.ref, 'comment', { ...body, rev: v.rev })).status).toBe(403);
    expect(t.writes).toHaveLength(3);
  });

  it('não aplica a ação se a tarefa mudou durante o envio dos arquivos', async () => {
    const t = setup();
    const d = await t.open('ana@example.com');
    t.state.during = () => (t.state.issue = { ...t.state.issue, status: 'done' });
    const files = [{ name: 'a.txt', type: 'text/plain', data: 'b2k=' }];
    expect((await t.act('ana@example.com', d.ref, 'changes', { rev: d.rev, draft: 'r', text: 'refaça', files })).status).toBe(409);
    expect(t.writes.map((w) => w.method)).toEqual(['UPLOAD']);
  });

  it('não publica se o envio demorado fez surgir uma pergunta que o comentário cancelaria, nem repete o que já gravou', async () => {
    const t = setup();
    const q = await t.open('ana@example.com', 1);
    const files = [{ name: 'a.txt', type: 'text/plain', data: 'b2k=' }];
    t.state.during = () => (t.state.supersede = true);
    expect((await t.act('ana@example.com', q.ref, 'comment', { rev: q.rev, draft: 'r', text: 'oi', files })).status).toBe(409);
    expect(t.writes.map((w) => w.method)).toEqual(['UPLOAD']);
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
