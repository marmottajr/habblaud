// Pendências da própria pessoa no Paperclip (specs/003-pendencias/). Tudo sai com a chave dela e só vai a ela: nada entra
// no snapshot nem na transmissão. A página manda uma referência opaca e o estado que leu (`rev`); o alvo é sempre
// resolvido na lista da própria pessoa. O texto digitado vai só ao Paperclip: nunca ao registro nem ao log.
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { maskSecrets } from '../../shared/activity';
import { tr } from '../../shared/i18n';
import { MESSAGE_MAX } from '../../shared/messages';
import type { InboxDetail, InboxItem, InboxList, InboxQuestion } from '../../shared/types';
import type { PaperclipCall } from '../sources/paperclip/actions';
import { allows, type AccountSet, type Role } from './acl';
import { forged, hash, opaque, readJson, stableUuid, text, type ActionReply } from './actions';
import type { Audit } from './audit';

const CACHE_MS = 15_000;
const PAGES_MAX = 20;
const BODY_SHOWN = 8_000;
const COMMENTS_SHOWN = 30;
const WRITES_PER_MIN = 20;
const READS_PER_MIN = 120;

export interface InboxSource {
  companies(): { companyId: string; account: string }[];
  agentName(agentId: string): string | undefined;
}

export interface InboxDeps {
  source: InboxSource;
  /** Chamadas com a chave que está no arquivo; undefined = arquivo ilegível ou vazio. */
  paperclip(keyFile: string): PaperclipCall | undefined;
  acl: {
    accountsOf(email: string): AccountSet | undefined;
    roleOf(email: string, account: string | undefined): Role;
    keyFile(email: string): string | undefined;
  };
  audit: Audit;
  origin: string;
  /** Endereço público do Paperclip, para o link da tarefa. */
  publicUrl?: string;
  now?: () => number;
}

export type InboxVerb = 'approve' | 'changes' | 'comment' | 'answer';

export function inboxRoute(path: string): { ref?: string; verb?: InboxVerb } | undefined {
  const m = /^\/api\/team\/inbox(?:\/([0-9a-f]{16})(?:\/(approve|changes|comment|answer))?)?$/.exec(path);
  return m ? { ref: m[1], verb: m[2] as InboxVerb | undefined } : undefined;
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const recs = (v: unknown): Rec[] => (Array.isArray(v) ? v.map(rec) : []);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
/** Texto do Paperclip como a página o mostra: sem segredo aparente e com tamanho máximo. */
const shown = (v: unknown, max: number): string => {
  const t = maskSecrets(typeof v === 'string' ? v : '');
  return t.length > max ? `${t.slice(0, max)}…` : t;
};
const enc = encodeURIComponent;

/** O link da tarefa, só se continuar dentro do endereço público configurado. */
export function taskLink(base: string | undefined, href: unknown): string | undefined {
  if (!base || typeof href !== 'string' || !/^\/(?!\/)[^\\\u0000-\u001f\u007f]*$/.test(href)) return undefined;
  try {
    const url = new URL(href, base);
    return url.origin === new URL(base).origin ? url.href : undefined;
  } catch {
    return undefined;
  }
}

interface Entry {
  ref: string;
  kind: InboxItem['kind'];
  companyId: string;
  account: string;
  issueId?: string;
  interactionId?: string;
  href?: unknown;
  item: InboxItem;
}

interface Mine {
  call: PaperclipCall;
  me: string;
  /** Empresas que a chave alcança. */
  companies: Set<string>;
}

interface Loaded {
  entry: Entry;
  issue: Rec;
  comments: Rec[];
  detail: InboxDetail;
  /** Agente para quem "pedir mudanças" devolve a tarefa. */
  returnTo?: string;
}

class Upstream extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

const refused = (status: number): ActionReply => {
  if (status === 401) return fail(403, tr('sua chave do Paperclip não vale mais: ligue a conta de novo'));
  if (status === 403) return fail(403, tr('sua conta do Paperclip não tem permissão para isto'));
  return fail(status === 409 || status === 422 ? 409 : 502, tr('o Paperclip recusou a ação (HTTP {0})', [status]));
};
const fail = (status: number, error: string): ActionReply => ({ status, body: { error } });
const unreachable = () => fail(502, tr('o Paperclip não respondeu; confira lá antes de repetir'));

export class TeamInbox {
  private readonly cache = new Map<string, { at: number; me: string; list: Entry[] }>();
  private readonly busy = new Set<string>();
  private readonly hits = new Map<string, number[]>();
  private readonly now: () => number;

  constructor(private readonly deps: InboxDeps) {
    this.now = deps.now ?? Date.now;
  }

  private limited(key: string, max: number): boolean {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((x) => t - x < 60_000);
    if (recent.length >= max) return true;
    recent.push(t);
    this.hits.set(key, recent);
    return false;
  }

  private async get(call: PaperclipCall, path: string): Promise<unknown> {
    const r = await call('GET', path);
    if (r.status < 200 || r.status >= 300 || r.data === undefined) throw new Upstream(r.status);
    return r.data;
  }

  /** A chave da pessoa e quem ela é no Paperclip; undefined = não ligou a conta. */
  private async mine(email: string): Promise<Mine | undefined> {
    const file = this.deps.acl.keyFile(email);
    const call = file ? this.deps.paperclip(file) : undefined;
    if (!call) return undefined;
    // Perguntado a cada vez: a chave do arquivo pode ter sido trocada (outra conta).
    const who = rec(await this.get(call, '/cli-auth/me'));
    const me = str(rec(who.user).id);
    if (!me) throw new Upstream(502);
    return { call, me, companies: new Set(Array.isArray(who.companyIds) ? who.companyIds.filter((x): x is string => typeof x === 'string') : []) };
  }

  private async entries(email: string, mine: Mine, fresh: boolean): Promise<Entry[]> {
    const set = this.deps.acl.accountsOf(email);
    // A permissão é conferida a cada pedido, também sobre o que está no cache.
    const allowed = (account: string) => !!set && allows(set, account);
    const cached = this.cache.get(email);
    if (!fresh && cached && cached.me === mine.me && this.now() - cached.at < CACHE_MS) return cached.list.filter((e) => allowed(e.account) && mine.companies.has(e.companyId));
    const out: Entry[] = [];
    for (const c of this.deps.source.companies()) {
      if (!allowed(c.account) || !mine.companies.has(c.companyId)) continue;
      let cursor: string | undefined;
      for (let page = 0; page < PAGES_MAX; page++) {
        const feed = rec(await this.get(mine.call, `/companies/${enc(c.companyId)}/attention?view=mine&limit=100${cursor ? `&cursor=${enc(cursor)}` : ''}`));
        for (const raw of recs(feed.items)) {
          const entry = this.entry(raw, c, mine.me);
          if (entry) out.push(entry);
        }
        cursor = str(feed.nextCursor);
        if (!cursor) break;
      }
    }
    this.cache.set(email, { at: this.now(), me: mine.me, list: out });
    return out;
  }

  private entry(raw: Rec, company: { companyId: string; account: string }, me: string): Entry | undefined {
    const source = str(raw.sourceKind);
    const subject = rec(raw.subject);
    const audience = str(rec(raw.audience).userId);
    // Aprovações já aparecem junto do agente; item de outra pessoa não passa, mesmo que o Paperclip o devolva.
    if (!source || source === 'approval' || !str(subject.id) || (audience && audience !== me)) return undefined;
    const related = rec(raw.relatedIssue);
    const issueId = str(subject.kind) === 'issue' ? str(subject.id) : str(related.id);
    const kind: InboxItem['kind'] =
      source === 'review' ? 'review'
      : source === 'issue_thread_interaction' ? 'question'
      : source === 'blocker_attention' ? 'blocked'
      : source === 'recovery_action' ? 'recovery'
      : 'other';
    const ref = opaque(`${company.companyId}|${source}|${str(subject.id)}`);
    const title = [str(related.title), str(subject.title)].filter((t, i, all) => t && all.indexOf(t) === i).join(' — ');
    const identifier = str(subject.identifier) ?? str(related.identifier);
    const agentId = str(rec(subject.metadata).assigneeAgentId) ?? str(rec(subject.metadata).createdByAgentId) ?? str(rec(related.metadata).assigneeAgentId);
    const agent = agentId ? this.deps.source.agentName(agentId) : undefined;
    const since = Date.parse(str(raw.activityAt) ?? '');
    // O motivo, para o que não tem conversa que explique (o texto é do Paperclip).
    const why = kind === 'review' || kind === 'question' ? undefined : str(raw.whyNow);
    return {
      ref,
      kind,
      companyId: company.companyId,
      account: company.account,
      issueId,
      interactionId: kind === 'question' ? str(subject.id) : undefined,
      href: subject.href,
      item: {
        ref,
        kind,
        title: shown(title || identifier || tr('sem título'), 200),
        account: company.account,
        ...(identifier ? { identifier } : {}),
        ...(agent ? { agent } : {}),
        ...(Number.isFinite(since) ? { since } : {}),
        ...(why ? { why: shown(why, 300) } : {}),
      },
    };
  }

  async list(email: string): Promise<ActionReply> {
    if (this.limited(`r|${email}`, READS_PER_MIN)) return fail(429, tr('muitas ações em pouco tempo; espere um minuto'));
    const reply = (body: InboxList): ActionReply => ({ status: 200, body });
    try {
      const mine = await this.mine(email);
      if (!mine) return reply({ linked: false, items: [], at: this.now() });
      const list = await this.entries(email, mine, false);
      return reply({ linked: true, items: list.map((e) => e.item), at: this.now() });
    } catch (e) {
      return e instanceof Upstream ? refused(e.status) : unreachable();
    }
  }

  private questions(interaction: Rec): InboxQuestion[] | undefined {
    if (str(interaction.kind) !== 'ask_user_questions' || str(interaction.status) !== 'pending') return undefined;
    const out = recs(rec(interaction.payload).questions).map((q) => ({
      id: str(q.id) ?? '',
      prompt: shown(q.prompt, 4000),
      ...(str(q.helpText) ? { help: shown(q.helpText, 4000) } : {}),
      multi: q.selectionMode === 'multi',
      required: q.required === true,
      allowOther: q.allowOther === true,
      options: recs(q.options).map((o) => ({
        id: str(o.id) ?? '',
        label: shown(o.label, 1000),
        ...(str(o.description) ? { description: shown(o.description, 2000) } : {}),
        ...(o.freeText === true ? { freeText: true } : {}),
      })),
    }));
    return out.length ? out : undefined;
  }

  private async load(email: string, mine: Mine, entry: Entry): Promise<Loaded> {
    const base: InboxDetail = { ...entry.item, description: '', status: '', comments: [], rev: '' };
    const link = taskLink(this.deps.publicUrl, entry.href);
    if (link) base.href = link;
    if (!entry.issueId) return { entry, issue: {}, comments: [], detail: base };
    const path = `/issues/${enc(entry.issueId)}`;
    const issue = rec(await this.get(mine.call, path));
    const comments = recs(await this.get(mine.call, `${path}/comments`))
      .filter((c) => !c.deletedAt)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const role = this.deps.acl.roleOf(email, entry.account);
    const actionable = role !== 'viewer' && (entry.kind === 'review' || entry.kind === 'question');
    // Só quem vai agir precisa saber das perguntas pendentes; para ler, não.
    const interactions = actionable ? recs(await this.get(mine.call, `${path}/interactions`)) : [];
    const interaction = entry.interactionId ? interactions.find((i) => i.id === entry.interactionId) : undefined;
    const status = str(issue.status) ?? '';
    const last = [...comments].reverse().find((c) => str(c.authorAgentId));
    const returnTo = str(rec(issue.executionState).returnAssignee ? rec(rec(issue.executionState).returnAssignee).agentId : undefined) ?? str(last?.authorAgentId) ?? str(issue.createdByAgentId);
    const rev = hash(status, String(issue.assigneeAgentId), String(issue.assigneeUserId), String(issue.updatedAt), String(comments.at(-1)?.id), String(interaction?.status)).slice(0, 16);
    const detail: InboxDetail = {
      ...base,
      status,
      rev,
      description: shown(issue.description, BODY_SHOWN),
      comments: comments.slice(-COMMENTS_SHOWN).map((c) => {
        const agentId = str(c.authorAgentId);
        const own = str(c.authorUserId) === mine.me;
        return {
          author: (agentId && this.deps.source.agentName(agentId)) || str(rec(c.actorProfile).name) || (agentId ? tr('Agente do Paperclip') : tr('pessoa')),
          mine: own,
          at: Date.parse(String(c.createdAt)) || 0,
          body: shown(c.body, BODY_SHOWN),
        };
      }),
    };
    if (actionable) {
      // Revisão por política pendente: um comentário pode concluir a tarefa, então só há os botões.
      const policy = rec(issue.executionState).status === 'pending';
      if (entry.kind === 'review' && status === 'in_review') {
        detail.approve = true;
        const name = returnTo ? this.deps.source.agentName(returnTo) : undefined;
        if (name) detail.changes = name;
      }
      // Há pergunta que um comentário cancela (supersedeOnUserComment): então também não há caixa de comentário.
      const cancels = interactions.some((i) => i.status === 'pending' && rec(i.payload).supersedeOnUserComment === true);
      if (!policy && !cancels) {
        const agent = str(issue.assigneeAgentId);
        detail.comment = !agent ? 'silent' : ['done', 'cancelled', 'blocked'].includes(status) ? 'reopens' : 'wakes';
      }
      const questions = interaction ? this.questions(interaction) : undefined;
      if (questions) detail.questions = questions;
    }
    return { entry, issue, comments, detail, returnTo };
  }

  async detail(email: string, ref: string): Promise<ActionReply> {
    if (this.limited(`r|${email}`, READS_PER_MIN)) return fail(429, tr('muitas ações em pouco tempo; espere um minuto'));
    try {
      const mine = await this.mine(email);
      const entry = mine && (await this.entries(email, mine, false)).find((e) => e.ref === ref);
      if (!mine || !entry) return fail(404, tr('este item não está mais esperando por você'));
      return { status: 200, body: (await this.load(email, mine, entry)).detail };
    } catch (e) {
      return e instanceof Upstream ? refused(e.status) : unreachable();
    }
  }

  async act(req: IncomingMessage, ref: string, verb: InboxVerb, email: string): Promise<ActionReply> {
    if (this.limited(`w|${email}`, WRITES_PER_MIN)) {
      req.resume();
      return fail(429, tr('muitas ações em pouco tempo; espere um minuto'));
    }
    const actionId = randomUUID();
    let role: Role = 'viewer';
    let account: string | undefined;
    let target: string | undefined;
    let code: string | undefined;
    const entry = (result: 'attempt' | 'ok' | 'denied' | 'failed', status: number) =>
      this.deps.audit({ id: actionId, email, role, kind: `inbox-${verb}`, account, target, ...(code ? { code } : {}), result, status });
    const done = (r: ActionReply): ActionReply => {
      entry(r.status < 300 ? 'ok' : r.status < 500 ? 'denied' : 'failed', r.status);
      return r;
    };
    if (forged(req, this.deps.origin)) {
      req.resume();
      return done(fail(403, tr('origem recusada')));
    }
    const body = await readJson(req);
    if (!body) return done(fail(400, tr('pedido inválido')));
    if (this.busy.has(ref)) return done(fail(409, tr('essa ação já está em andamento')));
    this.busy.add(ref);
    try {
      const mine = await this.mine(email);
      if (!mine) return done(fail(403, tr('sua conta do Paperclip ainda não está ligada ao escritório')));
      // Sem cache: age sobre o que está no Paperclip agora.
      const found = (await this.entries(email, mine, true)).find((e) => e.ref === ref);
      if (!found) return done(fail(404, tr('este item não está mais esperando por você')));
      account = found.account;
      target = found.issueId;
      role = this.deps.acl.roleOf(email, account);
      if (role === 'viewer') return done(fail(403, tr('seu papel não permite esta ação')));
      const loaded = await this.load(email, mine, found);
      if (body.rev !== loaded.detail.rev) return done(fail(409, tr('o item mudou; confira antes de agir')));
      const planned = this.plan(verb, body, loaded, email, actionId);
      if (!('method' in planned)) return done(planned);
      code = planned.code;
      // Sem registro não há ação: grava a tentativa antes de tocar no Paperclip.
      if (!entry('attempt', 0)) return fail(503, tr('o registro de ações está indisponível; nada foi feito'));
      const r = await mine.call(planned.method, planned.path, planned.body);
      this.cache.delete(email);
      return done(r.status >= 200 && r.status < 300 ? { status: 200, body: { ok: true } } : refused(r.status));
    } catch (e) {
      return done(e instanceof Upstream ? refused(e.status) : unreachable());
    } finally {
      this.busy.delete(ref);
    }
  }

  /** A chamada que a ação faz no Paperclip, ou a recusa. */
  private plan(
    verb: InboxVerb,
    body: Rec,
    { entry, issue, detail, returnTo }: Loaded,
    email: string,
    actionId: string,
  ): ActionReply | { method: 'POST' | 'PATCH'; path: string; body: Rec; code?: string } {
    const path = `/issues/${enc(entry.issueId ?? '')}`;
    const notAllowed = fail(409, tr('essa ação não vale para este item'));
    const mark = (id: string) => `\n\n— ${tr('via escritório (ação {0})', [id.slice(0, 8)])}`;

    if (verb === 'approve') return detail.approve ? { method: 'PATCH', path, body: { status: 'done' } } : notAllowed;

    if (verb === 'answer') {
      if (!detail.questions) return notAllowed;
      const answers = answersFor(detail.questions, body.answers);
      if (!answers) return fail(400, tr('confira as respostas: falta uma obrigatória ou há texto sem a opção dele marcada'));
      return { method: 'POST', path: `${path}/interactions/${enc(entry.interactionId ?? '')}/respond`, body: { answers } };
    }

    const message = text(body.text, MESSAGE_MAX);
    if (!message) return fail(400, tr('escreva a mensagem (até {0} caracteres)', [MESSAGE_MAX]));

    if (verb === 'changes') {
      if (!detail.changes || !returnTo) return notAllowed;
      const comment = `${message}${mark(actionId)}`;
      const code = actionId.slice(0, 8);
      // Com política de execução o próprio Paperclip devolve a quem executou.
      return rec(issue.executionState).status === 'pending'
        ? { method: 'PATCH', path, body: { status: 'in_progress', comment }, code }
        : { method: 'PATCH', path, body: { status: 'todo', assigneeAgentId: returnTo, assigneeUserId: null, comment }, code };
    }

    if (!detail.comment) return notAllowed;
    // A chave vem do rascunho (`draft`), não do estado: se a resposta se perder, o reenvio é o mesmo comentário.
    const draft = text(body.draft, 100);
    if (!draft) return fail(400, tr('pedido inválido'));
    const key = stableUuid(email, entry.ref, draft, message);
    return { method: 'POST', path: `${path}/comments`, body: { body: `${message}${mark(key)}`, clientRequestId: key }, code: key.slice(0, 8) };
  }
}

/** Respostas conferidas contra as perguntas: só opções que existem, uma quando é escolha única. */
export function answersFor(questions: InboxQuestion[], raw: unknown): { questionId: string; optionIds: string[]; otherText?: string }[] | undefined {
  const given = new Map(recs(raw).map((a) => [a.questionId, a]));
  const out: { questionId: string; optionIds: string[]; otherText?: string }[] = [];
  for (const q of questions) {
    const a = rec(given.get(q.id));
    const ids = Array.isArray(a.optionIds) ? [...new Set(a.optionIds.filter((x): x is string => typeof x === 'string'))] : [];
    if (ids.some((id) => !q.options.some((o) => o.id === id)) || (!q.multi && ids.length > 1)) return undefined;
    const wantsText = q.allowOther || q.options.some((o) => o.freeText && ids.includes(o.id));
    // Texto sem a opção que o pede seria descartado calado: melhor recusar.
    if (!wantsText && str(a.otherText)) return undefined;
    const otherText = wantsText ? text(a.otherText, MESSAGE_MAX) : undefined;
    if (!ids.length && !otherText) {
      if (q.required) return undefined;
      continue;
    }
    out.push({ questionId: q.id, optionIds: ids, ...(otherText ? { otherText } : {}) });
  }
  return out.length ? out : undefined;
}
