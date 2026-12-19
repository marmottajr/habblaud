import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { AgendaList, InboxDetail, InboxList, RunView } from '../../shared/types';
import { parseAcl, roleIn, seesAgent } from './acl';
import { fileHeaders } from './inbox-files';
import type { AuditEntry } from './audit';
import { answersFor, inboxRoute, taskLink, TeamInbox, teamRoute, type InboxVerb } from './inbox';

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
      'lia@example.com': { accounts: { c1: 'operator' }, paperclipKey: '/keys/lia', agents: ['ada'] },
      'rui@example.com': { accounts: { c1: 'operator' }, paperclipKey: '/keys/rui', agents: ['Outro'] },
    },
  }),
)!;

const item = (sourceKind: string, id: string, userId: string, subjectKind = 'issue', agent: string | null = 'a1') => ({
  sourceKind,
  activityAt: '2026-01-02T03:04:05.000Z',
  audience: { kind: 'user', userId },
  subject: { kind: subjectKind, id, title: `título ${id}`, identifier: 'T-1', href: '/T/issues/T-1', metadata: agent ? { createdByAgentId: agent } : {} },
  relatedIssue: subjectKind === 'interaction' ? { kind: 'issue', id: 'i2', title: 'tarefa' } : null,
});

function setup() {
  const writes: Array<{ key: string; method: string; path: string; body: unknown }> = [];
  const audit: AuditEntry[] = [];
  const state = { supersede: false, issue: { status: 'in_review', assigneeUserId: 'u-ana', assigneeAgentId: null, updatedAt: 't1', description: 'Bearer abcdef123456' } as Record<string, unknown>, reply: 200, during: undefined as undefined | (() => void), done: [
    { id: 'd1', status: 'done', title: 'antiga', identifier: 'T-7', assigneeAgentId: 'a1', completedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'd2', status: 'done', title: 'nova', identifier: 'T-8', assigneeAgentId: 'a1', completedAt: '2026-01-03T00:00:00.000Z' },
    { id: 'd3', status: 'in_progress', title: 'reaberta' },
  ] as Record<string, unknown>[],
    routines: [
      { id: 'r1', status: 'active', title: 'semanal', assigneeAgentId: 'a1', triggers: [{ kind: 'schedule', enabled: true, cronExpression: '30 9 * * 1', timezone: 'America/Sao_Paulo', nextRunAt: '2026-01-05T12:30:00.000Z' }], lastRun: { status: 'completed', completedAt: '2026-01-01T12:30:00.000Z' } },
      { id: 'r2', status: 'active', title: 'diária', triggers: [{ kind: 'schedule', enabled: true, cronExpression: '0 9 * * *', nextRunAt: '2026-01-03T12:00:00.000Z' }], lastRun: { status: 'failed', failureReason: 'x', completedAt: '2026-01-02T12:00:00.000Z' } },
      { id: 'r3', status: 'paused', title: 'parada', triggers: [{ kind: 'schedule', enabled: true, cronExpression: '0 8 * * 1', nextRunAt: '2026-01-04T11:00:00.000Z' }] },
      { id: 'r4', status: 'archived', title: 'arquivada', triggers: [{ kind: 'schedule', enabled: true }] },
      { id: 'r5', status: 'active', title: 'sem horário', triggers: [{ kind: 'webhook', enabled: true }] },
    ] as Record<string, unknown>[],
    run: 'run1',
    log: '',
    reads: [] as number[],
    logBytes: undefined as number | undefined,
    keyGone: [] as string[],
    dropKey: '',
    attentionDown: false, noAgent: false, tasks: [] as Record<string, unknown>[], sent: [] as Record<string, unknown>[], onRoutines: undefined as undefined | (() => void) };
  const inbox = new TeamInbox({
    source: {
      companies: () => [{ companyId: 'co', account: 'c1' }, { companyId: 'outra', account: 'c1' }],
      agentName: (id) => (id === 'a1' ? 'Ada' : undefined),
      target: (office) => (office === 'paperclip:a1' ? { companyId: 'co', agentId: 'a1', account: 'c1' } : office === 'paperclip:a2' ? { companyId: 'co', agentId: 'a2', account: 'c2' } : undefined),
    },
    paperclip: (file) => {
      const key = file.split('/').pop()!;
      if (state.keyGone?.includes(key)) return undefined;
      const call = async (method: string, path: string, body?: unknown) => {
      const ok = (data: unknown) => ({ status: 200, data });
      if (method !== 'GET') {
        writes.push({ key, method, path, body });
        return { status: state.reply, data: {} };
      }
      if (path === '/cli-auth/me') return ok({ user: { id: `u-${key}` }, companyIds: ['co'] });
      if (path.includes('/issues?status=done')) return ok(state.done);
      if (path.includes('/issues?assigneeUserId=')) return path.includes(`assigneeUserId=u-${key}&`) ? ok(state.tasks) : ok([]);
      if (path.includes('/issues?touchedByUserId=')) return path.includes(`touchedByUserId=u-${key}&`) ? ok(state.sent) : ok([]);
      if (path.endsWith('/routines')) {
        if (state.dropKey) state.keyGone.push(state.dropKey);
        const r = ok(structuredClone(state.routines));
        state.onRoutines?.();
        return r;
      }
      if (path.includes('/heartbeat-runs?agentId=a1')) return ok([{ id: state.run, status: 'running', startedAt: '2026-01-02T03:00:00.000Z', logBytes: state.logBytes ?? Buffer.byteLength(state.log) }]);
      if (path.startsWith(`/heartbeat-runs/${state.run}/log`)) {
        let offset = Number(/offset=(\d+)/.exec(path)![1]);
        const limit = Number(/limitBytes=(\d+)/.exec(path)![1]);
        // Como o Paperclip: alinhado, começa na linha seguinte.
        // Em bytes, como o Paperclip: um caractere cortado vira U+FFFD.
        const buf = Buffer.from(state.log);
        if (path.includes('alignStartToRecord=true') && offset > 0 && buf[offset - 1] !== 10) offset = buf.indexOf(10, offset) + 1;
        state.reads.push(offset);
        const part = buf.subarray(offset, offset + limit);
        return ok({ content: part.toString('utf8'), nextOffset: offset + part.length });
      }
      if (path.includes('/attention') && state.attentionDown) return { status: 500, data: {} };
      if (path.includes('/attention')) return ok({ items: [item('review', 'i1', `u-${key}`, 'issue', state.noAgent ? null : 'a1'), item('review', 'i9', 'u-outro'), item('approval', 'p1', `u-${key}`), item('issue_thread_interaction', 'q1', `u-${key}`, 'interaction')] });
      if (path.endsWith('/attachments')) return ok([{ id: ID_PNG, originalFilename: 'arte.png', contentType: 'image/png', byteSize: 8 }]);
      if (path.endsWith('/comments')) return ok([{ id: 'm1', authorAgentId: 'a1', body: `pronto [relatório](/api/attachments/${ID_HTML}/content)`, createdAt: '2026-01-02T03:00:00.000Z' }]);
      if (path.endsWith('/interactions')) return ok([{ id: 'q1', kind: 'ask_user_questions', status: 'pending', payload: { supersedeOnUserComment: state.supersede, questions: [{ id: 'q', prompt: 'Qual?', selectionMode: 'single', required: true, options: [{ id: 'o1', label: 'um' }] }] } }]);
      return ok(path.endsWith('/i2') ? { status: 'blocked', assigneeAgentId: 'a1', updatedAt: 't1' } : state.issue);
    };
      const files = {
        download: async (id: string) => ({ status: 200, type: id === ID_HTML ? 'text/html' : 'image/png', bytes: PNG }),
        upload: async (_company: string, issueId: string, f: { name: string }) => (writes.push({ key, method: 'UPLOAD', path: issueId, body: f.name }), state.during?.(), { status: 201, id: 'novo' }),
      };
      return { call, files, key };
    },
    acl: {
      accountsOf: (e) => ACL.users.get(e),
      roleOf: (e, a, n) => roleIn(ACL, e, a, n),
      keyFile: (e) => ACL.keys.get(e),
      seesAgent: (e, n) => seesAgent(ACL, e, n),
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

describe('agenda e execução', () => {
  const post = (t: ReturnType<typeof setup>, email: string, ref: string, body: unknown, origin = ORIGIN) => {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), { headers: { 'content-type': 'application/json', origin } }) as unknown as IncomingMessage;
    return t.inbox.runRoutine(req, ref, email);
  };

  it('lista as rotinas pela próxima execução e roda uma em nome de quem pode', async () => {
    const t = setup();
    const a = (await t.inbox.agenda('ana@example.com')).body as AgendaList;
    expect(a.items.map((i) => [i.title, i.paused, i.agent, i.agentId, i.last?.ok])).toEqual([
      ['diária', false, undefined, undefined, false],
      ['semanal', false, 'Ada', 'paperclip:a1', true],
      ['parada', true, undefined, undefined, undefined],
    ]);
    expect(a.items[1]).toMatchObject({ cron: '30 9 * * 1', timezone: 'America/Sao_Paulo', next: Date.parse('2026-01-05T12:30:00.000Z') });
    expect(a.items[2].next).toBeUndefined();
    expect(a.items.every((i) => i.canRun)).toBe(true);
    expect(((await t.inbox.agenda('vera@example.com')).body as AgendaList).items.some((i) => i.canRun)).toBe(false);
    expect((await t.inbox.agenda('fora@example.com')).body).toMatchObject({ items: [] });
    expect((await t.inbox.agenda('sem@example.com')).body).toMatchObject({ linked: false });

    const ref = a.items[1].ref;
    expect((await post(t, 'vera@example.com', ref, { draft: 'd' })).status).toBe(403);
    expect((await post(t, 'ana@example.com', ref, { draft: 'd' }, 'https://evil.example.com')).status).toBe(403);
    expect((await post(t, 'ana@example.com', ref, {})).status).toBe(400);
    expect((await post(t, 'ana@example.com', 'ffffffffffffffff', { draft: 'd' })).status).toBe(404);
    expect((await post(t, 'ana@example.com', ref, { draft: 'd' })).status).toBe(200);
    expect(t.writes.at(-1)).toMatchObject({ key: 'ana', method: 'POST', path: '/routines/r1/run', body: { source: 'manual' } });
    const key = (t.writes.at(-1)!.body as { idempotencyKey: string }).idempotencyKey;
    await post(t, 'ana@example.com', ref, { draft: 'd' });
    expect((t.writes.at(-1)!.body as { idempotencyKey: string }).idempotencyKey).toBe(key);
    // Com a lista "agents", a Agenda só mostra as rotinas dos agentes dela (rotina sem agente não entra).
    expect(((await t.inbox.agenda('lia@example.com')).body as AgendaList).items.map((i) => [i.title, i.canRun])).toEqual([['semanal', true]]);
    expect(((await t.inbox.agenda('rui@example.com')).body as AgendaList).items).toEqual([]);
    const writes = t.writes.length;
    expect((await post(t, 'rui@example.com', ref, { draft: 'r' })).status).toBe(404);
    expect(t.writes.length).toBe(writes);
    // Reatribuída durante as leituras para um agente fora da lista: não roda.
    t.state.onRoutines = () => ((t.state.routines[0].assigneeAgentId = 'a9'), (t.state.onRoutines = undefined));
    expect((await post(t, 'lia@example.com', ref, { draft: 'l' })).status).toBe(409);
    expect(t.writes.length).toBe(writes);
    expect(t.audit.filter((e) => e.kind === 'agenda-run').map((e) => e.result)).toContain('attempt');
    // Chave desligada durante as leituras: nada é enviado.
    const before = t.writes.length;
    t.state.dropKey = 'ana';
    expect((await post(t, 'ana@example.com', ref, { draft: 'e' })).status).toBe(409);
    expect(t.writes.length).toBe(before);
  });

  it('lê a execução em pedaços, recomeça quando muda e só para quem vê o agente', async () => {
    const t = setup();
    const ev = (o: unknown) => `${JSON.stringify({ stream: 'stdout', chunk: JSON.stringify(o) })}\n`;
    t.state.log = ev({ type: 'acpx.text_delta', text: 'oi' });
    // Rodando, o texto do fim espera o próximo evento.
    expect((await t.inbox.runLog('ana@example.com', 'paperclip:a1', null, 0)).body).toMatchObject({ events: [], next: 0 });
    t.state.log += ev({ type: 'acpx.tool_call', tag: 'tool_call', toolCallId: 'k', name: 'Bash' });
    const first = (await t.inbox.runLog('ana@example.com', 'paperclip:a1', null, 0)).body as RunView;
    expect(first).toMatchObject({ linked: true, running: true, events: [{ kind: 'text', text: 'oi' }, { kind: 'tool', id: 'k' }], next: t.state.log.length });
    t.state.log += ev({ type: 'acpx.result', summary: 'fim' });
    const more = (await t.inbox.runLog('ana@example.com', 'paperclip:a1', first.run!, first.next)).body as RunView;
    expect(more.events).toEqual([{ kind: 'result', text: 'fim' }]);
    t.state.run = 'run2';
    t.state.log = ev({ type: 'acpx.result', summary: 'nova' });
    const other = (await t.inbox.runLog('ana@example.com', 'paperclip:a1', first.run!, more.next)).body as RunView;
    expect(other.run).not.toBe(first.run);
    expect(other.events).toEqual([{ kind: 'result', text: 'nova' }]);
    expect((await t.inbox.runLog('ana@example.com', 'paperclip:a2', null, 0)).status).toBe(404);
    expect((await t.inbox.runLog('fora@example.com', 'paperclip:a1', null, 0)).status).toBe(404);
    expect((await t.inbox.runLog('sem@example.com', 'paperclip:a1', null, 0)).body).toMatchObject({ linked: false });
  });

  it('registro grande abre pelo final e uma linha maior que o pedaço não trava a leitura', async () => {
    const t = setup();
    const ev = (text: string) => `${JSON.stringify({ stream: 'stdout', chunk: JSON.stringify({ type: 'acpx.result', summary: text }) })}\n`;
    const huge = `${JSON.stringify({ stream: 'stdout', chunk: 'x'.repeat(600 * 1024) })}\n`;
    t.state.log = ev('começo') + 'y'.repeat(700 * 1024) + '\n' + ev('fim');
    const first = (await t.inbox.runLog('ana@example.com', 'paperclip:a1', null, 0)).body as RunView;
    expect(first.events).toEqual([{ kind: 'result', text: 'fim' }]);
    expect(t.state.reads[0]).toBeGreaterThan(0);
    expect(first.next).toBe(Buffer.byteLength(t.state.log));
    t.state.log += huge + ev('depois');
    const more = (await t.inbox.runLog('ana@example.com', 'paperclip:a1', first.run!, first.next)).body as RunView;
    expect(more.events).toEqual([{ kind: 'result', text: 'depois' }]);
    expect(more.next).toBe(Buffer.byteLength(t.state.log));
  });

  it('texto segurado antes de uma linha enorme não se perde; caractere cortado no alinhamento não pula linha', async () => {
    const t = setup();
    const text = `${JSON.stringify({ stream: 'stdout', chunk: JSON.stringify({ type: 'acpx.text_delta', text: 'antes' }) })}\n`;
    const res = (s: string) => `${JSON.stringify({ stream: 'stdout', chunk: JSON.stringify({ type: 'acpx.result', summary: s }) })}\n`;
    t.state.log = res('r1') + text;
    const a = (await t.inbox.runLog('ana@example.com', 'paperclip:a1', null, 0)).body as RunView;
    expect(a.events).toEqual([{ kind: 'result', text: 'r1' }]);
    t.state.log += `${JSON.stringify({ stream: 'stderr', chunk: 'z'.repeat(600 * 1024) })}\n` + res('depois');
    const b = (await t.inbox.runLog('ana@example.com', 'paperclip:a1', a.run!, a.next)).body as RunView;
    expect(b.events).toEqual([{ kind: 'text', text: 'antes' }, { kind: 'result', text: 'depois' }]);
    // O registro cresceu depois do tamanho informado: o pedaço alinhado termina no meio de um caractere de 4 bytes de
    // uma linha curta, que não pode ser pulada.
    const t2 = setup();
    const head = res('h');
    const emoji = res('😀'.repeat(50));
    const prefix = Buffer.byteLength(emoji.slice(0, emoji.indexOf('😀')));
    const lenA = 524288 - prefix - 4 * 10 - 2;
    const filler = res('a'.repeat(lenA - Buffer.byteLength(res(''))));
    t2.state.log = head + filler + emoji + res('fim');
    t2.state.logBytes = 524288 + 5;
    const c = (await t2.inbox.runLog('ana@example.com', 'paperclip:a1', null, 0)).body as RunView;
    const d = (await t2.inbox.runLog('ana@example.com', 'paperclip:a1', c.run!, c.next)).body as RunView;
    expect([...c.events, ...d.events].slice(-2)).toEqual([{ kind: 'result', text: '😀'.repeat(50) }, { kind: 'result', text: 'fim' }]);
  });

  it('uma linha por horário da rotina', async () => {
    const t = setup();
    t.state.routines = [{ id: 'r1', status: 'active', title: 'duas vezes', triggers: [
      { id: 'tA', kind: 'schedule', enabled: true, cronExpression: '0 18 * * *', nextRunAt: '2026-01-02T21:00:00.000Z' },
      { id: 'tB', kind: 'schedule', enabled: true, cronExpression: '0 9 * * *', nextRunAt: '2026-01-02T12:00:00.000Z' },
      { id: 'tC', kind: 'schedule', enabled: false, nextRunAt: '2026-01-02T10:00:00.000Z' },
    ] }];
    const a = (await t.inbox.agenda('ana@example.com')).body as AgendaList;
    expect(a.items.map((i) => i.cron)).toEqual(['0 9 * * *', '0 18 * * *']);
    expect(new Set(a.items.map((i) => i.ref)).size).toBe(2);
    expect(new Set(a.items.map((i) => i.routine)).size).toBe(1);
  });

  it('rotas', () => {
    expect(teamRoute('/api/team/agenda')).toEqual({ agenda: true });
    expect(teamRoute('/api/team/agenda/0123456789abcdef/run')).toEqual({ agenda: true, ref: '0123456789abcdef' });
    expect(teamRoute('/api/team/run/paperclip:abc-1')).toEqual({ run: 'paperclip:abc-1' });
    for (const bad of ['/api/team/agenda/x/run', '/api/team/run/claude:abc', '/api/team/run/paperclip:../x']) expect(teamRoute(bad)).toBeUndefined();
  });
});

describe('recentes', () => {
  it('lista as concluídas mais novas primeiro e o comentário reabre a tarefa com o agente', async () => {
    const t = setup();
    const recent = (email: string) => t.inbox.list(email, 'recent').then((r) => r.body as InboxList);
    const r = await recent('ana@example.com');
    expect(r.items.map((i) => [i.title, i.kind, i.agent])).toEqual([['nova', 'done', 'Ada'], ['antiga', 'done', 'Ada']]);
    expect((await recent('fora@example.com')).items).toEqual([]);
    expect(await recent('sem@example.com')).toMatchObject({ linked: false });
    // Com a lista "agents", só as dos agentes dela e as da própria pessoa.
    expect((await recent('lia@example.com')).items.map((i) => i.title)).toEqual(['nova', 'antiga']);
    expect((await recent('rui@example.com')).items).toEqual([]);
    // Reatribuída a um agente fora da lista depois da leitura: o detalhe não abre mais.
    const lia = (await recent('lia@example.com')).items[0].ref;
    t.state.issue = { status: 'done', assigneeAgentId: 'a9', updatedAt: 't1', description: 'feito' };
    expect((await t.inbox.detail('lia@example.com', lia)).status).toBe(404);
    t.state.issue = { status: 'done', assigneeAgentId: 'a1', updatedAt: 't1', description: 'feito' };
    const d = (await t.inbox.detail('ana@example.com', r.items[0].ref)).body as InboxDetail;
    expect(d).toMatchObject({ kind: 'done', comment: 'reopens', href: 'https://paperclip.example.com/T/issues/T-8' });
    expect(d.approve).toBeUndefined();
    expect(((await t.inbox.detail('vera@example.com', r.items[0].ref)).body as InboxDetail).comment).toBeUndefined();
    const sent = await t.act('ana@example.com', r.items[0].ref, 'comment', { rev: d.rev, text: 'ajusta o título', draft: 'r1' });
    expect(sent.status).toBe(200);
    expect(t.writes.at(-1)).toMatchObject({ key: 'ana', method: 'POST', path: '/issues/d2/comments' });
    expect((await t.act('ana@example.com', r.items[0].ref, 'approve', { rev: d.rev })).status).toBe(409);
    // Pendências fora do ar não impedem abrir uma tarefa de Recentes.
    t.state.attentionDown = true;
    expect((await t.inbox.detail('ana@example.com', r.items[1].ref)).status).toBe(200);
  });
});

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

  it('com a lista "agents", só age se todo agente que a tarefa envolve estiver nela', async () => {
    const t = setup();
    // Tarefa só da pessoa, sem agente nenhum: vale o papel da conta (rotina sem agente segue só leitura).
    const own = setup();
    own.state.noAgent = true;
    // De outra pessoa, mesmo sem agente: só vê.
    expect((await own.open('rui@example.com')).approve).toBeUndefined();
    own.state.issue.assigneeUserId = 'u-rui';
    const d0 = await own.open('rui@example.com');
    expect([d0.approve, d0.comment, d0.changes]).toEqual([true, 'silent', undefined]);
    expect((await own.act('rui@example.com', d0.ref, 'comment', { rev: d0.rev, text: 'oi', draft: 'o' })).status).toBe(200);
    // Da própria pessoa, feita por agente fora da lista: também é dela.
    const mine = setup();
    mine.state.issue.assigneeUserId = 'u-rui';
    expect((await mine.open('rui@example.com')).approve).toBe(true);
    expect((await t.open('lia@example.com')).approve).toBe(true);
    expect((await t.open('rui@example.com')).approve).toBeUndefined();
    // Responsável fora da lista (o comentário o acordaria): só vê, e a ação é recusada.
    t.state.issue.assigneeAgentId = 'a9';
    const d = await t.open('lia@example.com');
    expect(d.approve).toBeUndefined();
    expect(d.comment).toBeUndefined();
    expect((await t.act('lia@example.com', d.ref, 'comment', { rev: d.rev, text: 'oi', draft: 'x' })).status).toBe(403);
    expect(t.writes).toEqual([]);
  });

  it('tarefa atribuída à pessoa entra nas pendências, com comentário e "Concluir"', async () => {
    const t = setup();
    t.state.tasks = [
      { id: 'i1', title: 'já no feed', status: 'todo', assigneeUserId: 'u-ana' },
      { id: 't1', title: 'Ligar para o cliente', identifier: 'T-9', status: 'todo', assigneeUserId: 'u-ana', updatedAt: '2026-01-02T00:00:00.000Z' },
      { id: 't2', title: 'de outra pessoa', status: 'todo', assigneeUserId: 'u-outro' },
    ];
    t.state.issue = { status: 'todo', assigneeUserId: 'u-ana', assigneeAgentId: null, updatedAt: 't1', description: '' };
    const items = (await t.list('ana@example.com')).items;
    expect(items.filter((i) => i.kind === 'task').map((i) => i.title)).toEqual(['Ligar para o cliente']);
    const d = await t.open('ana@example.com', items.findIndex((i) => i.kind === 'task'));
    expect([d.kind, d.approve, d.comment]).toEqual(['task', true, 'silent']);
    expect((await t.act('ana@example.com', d.ref, 'approve', { rev: d.rev })).status).toBe(200);
    expect(t.writes.at(-1)).toMatchObject({ key: 'ana', method: 'PATCH', body: { status: 'done' } });
    // Só leitura para quem não tem papel.
    expect((await t.list('vera@example.com')).items.some((i) => i.kind === 'task')).toBe(false);
  });

  it('tarefa dela que o feed traz como revisão fica revisão; reatribuída depois da lista, some', async () => {
    const t = setup();
    t.state.tasks = [{ id: 'i1', title: 'no feed', status: 'todo', assigneeUserId: 'u-ana' }, { id: 't1', title: 'Ligar', status: 'todo', assigneeUserId: 'u-ana' }];
    const items = (await t.list('ana@example.com')).items;
    expect(items.filter((i) => i.kind === 'review').length).toBe(1);
    expect(items.filter((i) => i.kind === 'task').map((i) => i.title)).toEqual(['Ligar']);
    t.state.issue = { status: 'todo', assigneeUserId: 'u-outro', assigneeAgentId: null, updatedAt: 't1', description: '' };
    const ref = items.find((i) => i.kind === 'task')!.ref;
    expect((await t.act('ana@example.com', ref, 'approve', { rev: 'x' })).status).not.toBe(200);
    expect(t.writes).toEqual([]);
  });

  it('tarefa que ela pediu a outra pessoa: "Você pediu", com comentário e sem "Concluir"', async () => {
    const t = setup();
    t.state.sent = [
      { id: 's1', title: 'Proposta para cliente', status: 'todo', assigneeUserId: 'u-outro', createdByUserId: 'u-ana' },
      { id: 's2', title: 'de outro', status: 'todo', assigneeUserId: 'u-outro', createdByUserId: 'u-outro' },
      { id: 's3', title: 'para agente', status: 'todo', assigneeAgentId: 'a1', createdByUserId: 'u-ana' },
    ];
    t.state.issue = { status: 'todo', assigneeUserId: 'u-outro', createdByUserId: 'u-ana', assigneeAgentId: null, updatedAt: 't1', description: '' };
    const items = (await t.list('ana@example.com')).items;
    expect(items.filter((i) => i.kind === 'sent').map((i) => i.title)).toEqual(['Proposta para cliente']);
    const d = await t.open('ana@example.com', items.findIndex((i) => i.kind === 'sent'));
    expect([d.approve, d.comment]).toEqual([undefined, 'silent']);
    expect((await t.act('ana@example.com', d.ref, 'approve', { rev: d.rev })).status).not.toBe(200);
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
    expect(d.files?.map((f) => [f.id, f.name, f.open])).toEqual([[ID_PNG, 'arte.png', true], [ID_HTML, 'relatório', true]]);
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

describe('visão Equipe (specs/007-aba-equipe)', () => {
  const aclOf = (dono: string) =>
    parseAcl(
      JSON.stringify({
        users: {
          'dono@example.com': { accounts: { '*': dono }, paperclipKey: '/keys/dono' },
          'carla@example.com': { accounts: { c1: 'operator' }, paperclipKey: '/keys/carla' },
        },
      }),
    )!;
  const issues = [
    { id: 'h1', title: 'ligar para o cliente', status: 'todo', identifier: 'T-1', assigneeUserId: 'u-carla', createdByUserId: 'u-dono', updatedAt: '2026-01-02T00:00:00.000Z' },
    { id: 'k1', title: 'proposta', status: 'in_review', identifier: 'T-2', assigneeAgentId: 'a1', createdByUserId: 'u-carla', updatedAt: '2026-01-03T00:00:00.000Z' },
    { id: 'k2', title: 'só comentou', status: 'todo', assigneeAgentId: 'a1', createdByUserId: 'u-dono' },
    { id: 'k3', title: 'para pessoa', status: 'todo', assigneeUserId: 'u-dono', createdByUserId: 'u-carla' },
  ];
  function make() {
    const paths: string[] = [];
    const s = { acl: aclOf('admin'), down: new Set<string>(), idFailed: 0, companies: [{ companyId: 'co', account: 'c1' }] };
    const inbox = new TeamInbox({
      source: { companies: () => s.companies, agentName: (id) => (id === 'a1' ? 'Ada' : undefined), target: () => undefined },
      paperclip: (file) => {
        const key = file.split('/').pop()!;
        const call = async (method: string, path: string) => {
          paths.push(path);
          if (method !== 'GET') return { status: 500, data: {} };
          if (path === '/cli-auth/me') return { status: 200, data: { user: { id: `u-${key}` }, companyIds: ['co'] } };
          const m = /(assigneeUserId|touchedByUserId)=([^&]+)/.exec(path);
          if (m && s.down.has(m[1])) return { status: 503, data: {} };
          if (m) return { status: 200, data: m[2] === 'u-carla' ? issues : [] };
          if (path.includes('/attention')) return { status: 200, data: { items: [] } };
          if (path.endsWith('/comments')) return { status: 200, data: [] };
          if (path.endsWith('/attachments')) return { status: 200, data: [] };
          return { status: 200, data: { status: 'in_review', assigneeAgentId: 'a1', updatedAt: 't1', description: 'x' } };
        };
        return { call, files: { download: async () => ({ status: 404 }), upload: async () => ({ status: 500 }) }, key };
      },
      acl: { accountsOf: (e) => s.acl.users.get(e), roleOf: (e, a, n) => roleIn(s.acl, e, a, n), keyFile: (e) => s.acl.keys.get(e), isAdmin: (e) => [...(s.acl.roles.get(e)?.values() ?? [])].includes('admin') },
      audit: () => true,
      origin: ORIGIN,
      people: async () => ({ list: [{ userId: 'u-dono', name: 'Dono' }, { userId: 'u-carla', name: 'Carla' }], failed: s.idFailed }),
    });
    return { inbox, paths, s };
  }

  it('o administrador vê o que está com cada pessoa e o que ela pediu a agentes, só para ler', async () => {
    const { inbox, paths } = make();
    expect(inbox.canSeeTeam('dono@example.com')).toBe(true);
    const r = await inbox.list('dono@example.com', 'team');
    const items = (r.body as InboxList).items;
    expect(items.map((i) => [i.kind, i.person, i.title, i.agent])).toEqual([
      ['asked', 'Carla', 'proposta', 'Ada'],
      ['held', 'Carla', 'ligar para o cliente', undefined],
    ]);
    // Abertas também em revisão; a própria pessoa (o dono) não é consultada.
    expect(paths.some((p) => p.includes('status=todo,in_progress,blocked,in_review'))).toBe(true);
    expect(paths.some((p) => p.includes('u-dono&'))).toBe(false);
    const d = (await inbox.detail('dono@example.com', items[0].ref)).body as InboxDetail;
    expect([d.approve, d.comment, d.changes, d.questions]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('quem não é administrador não vê a visão', async () => {
    const { inbox } = make();
    expect(inbox.canSeeTeam('carla@example.com')).toBe(false);
    expect((await inbox.list('carla@example.com', 'team')).status).toBe(403);
  });

  it('rebaixado, para de ver na hora, também o que estava no cache', async () => {
    const { inbox, s } = make();
    const items = ((await inbox.list('dono@example.com', 'team')).body as InboxList).items;
    expect(items.length).toBe(2);
    s.acl = aclOf('operator');
    expect((await inbox.list('dono@example.com', 'team')).status).toBe(403);
    expect((await inbox.detail('dono@example.com', items[0].ref)).status).toBe(404);
  });

  it('falha do Paperclip não vira equipe sem tarefas; falha de parte marca a lista como incompleta', async () => {
    const { inbox, s } = make();
    s.down = new Set(['assigneeUserId', 'touchedByUserId']);
    expect((await inbox.list('dono@example.com', 'team')).status).toBe(502);
    s.down = new Set(['touchedByUserId']);
    const r = (await inbox.list('dono@example.com', 'team')).body as InboxList;
    expect([r.partial, r.items.map((i) => i.kind)]).toEqual([true, ['held']]);
    // Não deu para saber quem é uma das pessoas: também incompleta.
    const t = make();
    t.s.idFailed = 1;
    expect(((await t.inbox.list('dono@example.com', 'team')).body as InboxList).partial).toBe(true);
  });

  it('antes de ler as empresas, só o administrador da ACL passa (e sem dados)', async () => {
    const { inbox, s } = make();
    s.companies = [];
    expect((await inbox.list('carla@example.com', 'team')).status).toBe(403);
    const r = await inbox.list('dono@example.com', 'team');
    expect([r.status, (r.body as InboxList).items]).toEqual([200, []]);
  });
});
