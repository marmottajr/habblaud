// Pendências da própria pessoa no Paperclip (specs/003-pendencias/). Tudo sai com a chave dela e só vai a ela: nada entra
// no snapshot nem na transmissão. A página manda uma referência opaca e o estado que leu (`rev`); o alvo é sempre
// resolvido na lista da própria pessoa. O texto digitado vai só ao Paperclip: nunca ao registro nem ao log.
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { maskSecrets } from '../../shared/activity';
import { tr } from '../../shared/i18n';
import { MESSAGE_MAX } from '../../shared/messages';
import { mergeRunEvents, readRunLog } from '../../shared/runlog';
import type { AgendaItem, AgendaList, InboxDetail, InboxItem, InboxList, InboxQuestion, InboxView, RunView } from '../../shared/types';
import type { PaperclipCall, PaperclipFiles } from '../sources/paperclip/actions';
import { allows, type AccountSet, type Role } from './acl';
import { forged, hash, opaque, readJson, stableUuid, text, type ActionReply } from './actions';
import type { Audit } from './audit';
import { ATTACHMENT_ID, cleanName, linkedFiles, opensInBrowser, uploadsFrom, type Upload } from './inbox-files';

const CACHE_MS = 15_000;
const PAGES_MAX = 20;
const BODY_SHOWN = 8_000;
const COMMENTS_SHOWN = 30;
/** Registro da execução: quanto se lê por pedido e, na primeira leitura, quantos pedaços no máximo. */
const LOG_CHUNK = 512 * 1024;
const LOG_CHUNKS_MAX = 4;
/** Concluídas mostradas por empresa em "Recentes". */
const RECENT_MAX = 50;
const TASKS_MAX = 50;
/** Visão Equipe: quantas tarefas "tocadas" por pessoa se leem para achar até TASKS_MAX pedidas por ela. */
const TOUCHED_MAX = 200;
const WRITES_PER_MIN = 20;
const READS_PER_MIN = 120;
/** Corpo com arquivos em base64 (20 MB viram ~27 MB) e quantas transferências ao mesmo tempo. */
const UPLOAD_BODY_MAX = 28 * 1024 * 1024;
const TRANSFERS_MAX = 3;
const UPLOADED_MS = 10 * 60_000;
/** Acima disto o pedido conta como transferência. */
const LIGHT_BODY = 128 * 1024;

export interface InboxSource {
  companies(): { companyId: string; account: string }[];
  agentName(agentId: string): string | undefined;
  /** O agente do Paperclip por trás do agente do escritório (`paperclip:<id>`). */
  target(officeId: string): { companyId: string; agentId: string; account: string } | undefined;
}

export interface InboxDeps {
  source: InboxSource;
  /** Chamadas e anexos com a chave do arquivo, lida uma vez; undefined = arquivo ilegível ou vazio. */
  paperclip(keyFile: string): { call: PaperclipCall; files: PaperclipFiles; key: string } | undefined;
  acl: {
    accountsOf(email: string): AccountSet | undefined;
    roleOf(email: string, account: string | undefined, agent: string | null | undefined): Role;
    keyFile(email: string): string | undefined;
    /** Recentes e Agenda: com a lista "agents" da ACL, só o que é dos agentes dela (ausente = vê todos). */
    seesAgent?(email: string, agent: string | undefined): boolean;
    /** Administra alguma conta na ACL (antes de a fonte ler as empresas). */
    isAdmin?(email: string): boolean;
  };
  audit: Audit;
  origin: string;
  /** Endereço público do Paperclip, para o link da tarefa. */
  publicUrl?: string;
  /** Pessoas com chave ligada (todas, online ou não) e quem cada uma é no Paperclip: visão Equipe (specs/007). */
  people?: () => Promise<{ list: { userId: string; name: string }[]; failed: number }>;
  now?: () => number;
}

export type InboxVerb = 'approve' | 'changes' | 'comment' | 'answer';

/** Agenda (`/api/team/agenda[/:ref/run]`) e execução de um agente (`/api/team/run/:officeId`). */
export function teamRoute(path: string): { agenda?: true; ref?: string; run?: string } | undefined {
  const a = /^\/api\/team\/agenda(?:\/([0-9a-f]{16})\/run)?$/.exec(path);
  if (a) return { agenda: true, ...(a[1] ? { ref: a[1] } : {}) };
  const r = /^\/api\/team\/run\/(paperclip:[0-9a-zA-Z-]{1,64})$/.exec(path);
  return r ? { run: r[1] } : undefined;
}

export function inboxRoute(path: string): { ref?: string; verb?: InboxVerb; file?: string } | undefined {
  const m = /^\/api\/team\/inbox(?:\/([0-9a-f]{16})(?:\/(approve|changes|comment|answer)|\/files\/([0-9a-f-]{36}))?)?$/.exec(path);
  return m ? { ref: m[1], verb: m[2] as InboxVerb | undefined, ...(m[3] ? { file: m[3] } : {}) } : undefined;
}

export interface FileReply extends ActionReply {
  file?: { name: string; type?: string; bytes: Buffer };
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
  /** Id do agente do item no Paperclip, mesmo sem nome no escritório (o papel decide por ele). */
  agentId?: string;
  /** Recentes: atribuída à pessoa ou criada por ela (aparece mesmo fora da lista "agents"). */
  own?: boolean;
  item: InboxItem;
}

interface Mine {
  call: PaperclipCall;
  files: PaperclipFiles;
  /** Arquivo e impressão da chave validada em `/cli-auth/me`. */
  file: string;
  key: string;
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

/** O que decide se a ação planejada ainda vale (o `updatedAt` muda com o próprio envio). */
const stateOf = (issue: Rec) => JSON.stringify([issue.status, issue.assigneeAgentId, issue.assigneeUserId, rec(issue.executionState).status]);

class Upstream extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

const refused = (status: number): ActionReply => {
  if (status === 401) return fail(403, tr('sua chave do Paperclip não vale mais: ligue a conta de novo'));
  if (status === 403) return fail(403, tr('sua conta do Paperclip não tem permissão para isto'));
  // Sumiu ou saiu do que a pessoa vê (reatribuída): a tela tira a conversa.
  if (status === 404) return fail(404, tr('este item não está mais esperando por você'));
  return fail(status === 409 || status === 422 ? 409 : 502, tr('o Paperclip recusou a ação (HTTP {0})', [status]));
};
const fail = (status: number, error: string): ActionReply => ({ status, body: { error } });
const unreachable = () => fail(502, tr('o Paperclip não respondeu; confira lá antes de repetir'));

export class TeamInbox {
  /** Por visão e email (`${view}|${email}`). */
  private readonly cache = new Map<string, { at: number; me: string; list: Entry[]; partial?: boolean }>();
  /** Última leitura da visão Equipe saiu incompleta (por email). */
  private readonly partial = new Set<string>();
  private readonly busy = new Set<string>();
  /** Anexos já enviados de um rascunho: o reenvio aproveita em vez de duplicar. */
  private readonly uploaded = new Map<string, { id: string; at: number }>();
  private transfers = 0;
  private readonly hits = new Map<string, number[]>();
  private readonly now: () => number;

  constructor(private readonly deps: InboxDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** A ACL de agora, conferida de novo depois das chamadas ao Paperclip. */
  private allowedNow(email: string, account: string): boolean {
    const set = this.deps.acl.accountsOf(email);
    return !!set && allows(set, account);
  }

  /** Recentes e Agenda seguem a lista "agents" da ACL; Pendências e Equipe ficam como estão. */
  private sees(email: string, agent: string | undefined): boolean {
    return this.deps.acl.seesAgent?.(email, agent) ?? true;
  }

  /** O item de Recentes aparece: é da própria pessoa ou de agente que ela vê. */
  private seesEntry(email: string, e: Entry): boolean {
    return e.kind !== 'done' || !!e.own || this.sees(email, e.agentId ? this.deps.source.agentName(e.agentId) : undefined);
  }

  private forget(email: string): void {
    this.cache.delete(`mine|${email}`);
    this.cache.delete(`recent|${email}`);
    this.cache.delete(`team|${email}`);
  }

  /** Administra esta conta? A visão Equipe só lê (e só mostra) empresa de conta em que a pessoa é admin. */
  private adminOf(email: string, account: string): boolean {
    const set = this.deps.acl.accountsOf(email);
    return !!set && allows(set, account) && this.deps.acl.roleOf(email, account, null) === 'admin';
  }

  /** Vê a visão Equipe: administrador numa conta de empresa que a fonte lê (specs/007-aba-equipe/). */
  canSeeTeam(email: string): boolean {
    return !!this.deps.people && this.deps.source.companies().some((c) => this.adminOf(email, c.account));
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
    const client = file && this.deps.paperclip(file);
    if (!file || !client) return undefined;
    const { call, files, key } = client;
    // Perguntado a cada vez: a chave do arquivo pode ter sido trocada (outra conta).
    const who = rec(await this.get(call, '/cli-auth/me'));
    const me = str(rec(who.user).id);
    if (!me) throw new Upstream(502);
    return { call, files, file, key, me, companies: new Set(Array.isArray(who.companyIds) ? who.companyIds.filter((x): x is string => typeof x === 'string') : []) };
  }

  private async entries(email: string, mine: Mine, fresh: boolean, view: InboxView = 'mine'): Promise<Entry[]> {
    const set = this.deps.acl.accountsOf(email);
    // A permissão é conferida a cada pedido, também sobre o que está no cache.
    // Equipe: além de liberada, a conta precisa ser administrada por ela (conferido também sobre o cache).
    const allowed = (account: string) => !!set && allows(set, account) && (view !== 'team' || this.adminOf(email, account));
    const cached = this.cache.get(`${view}|${email}`);
    if (!fresh && cached && cached.me === mine.me && this.now() - cached.at < CACHE_MS) {
      if (view === 'team') {
        if (cached.partial) this.partial.add(email);
        else this.partial.delete(email);
      }
      return cached.list.filter((e) => allowed(e.account) && mine.companies.has(e.companyId) && this.seesEntry(email, e));
    }
    const out: Entry[] = [];
    // Visão Equipe: as outras pessoas com chave ligada (a própria fica nas pendências dela).
    const reads = { ok: 0, failed: 0 };
    const who = view === 'team' && this.deps.people ? await this.deps.people() : { list: [], failed: 0 };
    const people = who.list.filter((p) => p.userId !== mine.me);
    reads.failed += who.failed;
    for (const c of this.deps.source.companies()) {
      if (!allowed(c.account) || !mine.companies.has(c.companyId)) continue;
      if (view === 'team') {
        for (const p of people) out.push(...(await this.teamOf(mine, c, p, reads)));
        continue;
      }
      if (view === 'recent') {
        const done = recs(await this.get(mine.call, `/companies/${enc(c.companyId)}/issues?status=done&sortField=updated&sortDir=desc&limit=${RECENT_MAX}`));
        for (const raw of done.slice(0, RECENT_MAX)) {
          const entry = this.finished(raw, c, mine.me);
          if (entry) out.push(entry);
        }
        continue;
      }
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
      // Tarefas entre pessoas (specs/006), que o feed de atenção não traz (ou traz só como travada): as atribuídas a
      // mim e as que pedi a outra pessoa. Falha aqui não derruba as pendências.
      const open = 'status=todo,in_progress,blocked&sortField=updated&sortDir=desc';
      const mineTasks = recs(await this.get(mine.call, `/companies/${enc(c.companyId)}/issues?assigneeUserId=${enc(mine.me)}&${open}&limit=${TASKS_MAX}`).catch(() => []));
      const sentTasks = recs(await this.get(mine.call, `/companies/${enc(c.companyId)}/issues?touchedByUserId=${enc(mine.me)}&${open}&limit=${TASKS_MAX}`).catch(() => []));
      for (const raw of [...mineTasks.slice(0, TASKS_MAX), ...sentTasks.slice(0, TASKS_MAX)]) {
        const entry = this.task(raw, c, mine.me);
        if (!entry) continue;
        const at = out.findIndex((e) => e.issueId === entry.issueId);
        // A tarefa dela ganha da "travada" do feed (lá não há comentário nem "Concluir"); o resto do feed fica.
        if (at < 0) out.push(entry);
        else if (entry.kind === 'task' && (out[at].kind === 'blocked' || out[at].kind === 'other')) out[at] = entry;
      }
    }
    if (view === 'recent') out.sort((a, b) => (b.item.since ?? 0) - (a.item.since ?? 0));
    // Equipe: agrupada por pessoa (na ordem da ACL), a mais recente primeiro dentro de cada uma.
    if (view === 'team') {
      // Nenhuma leitura deu certo: é falha do Paperclip, não equipe sem tarefas.
      if (reads.failed && !reads.ok) throw new Upstream(502);
      if (reads.failed) this.partial.add(email);
      else this.partial.delete(email);
      const order = people.map((p) => p.name);
      out.sort((a, b) => order.indexOf(a.item.person ?? '') - order.indexOf(b.item.person ?? '') || (b.item.since ?? 0) - (a.item.since ?? 0));
    }
    this.cache.set(`${view}|${email}`, { at: this.now(), me: mine.me, list: out, ...(reads.failed ? { partial: true } : {}) });
    // A permissão pode ter mudado durante as leituras.
    return out.filter((e) => this.allowedNow(email, e.account) && (view !== 'team' || this.adminOf(email, e.account)) && this.seesEntry(email, e));
  }

  /** O item das duas visões com esta referência (pendências primeiro). */
  private async find(email: string, mine: Mine, ref: string, fresh: boolean): Promise<Entry | undefined> {
    let error: unknown;
    for (const view of ['mine', 'recent', ...(this.canSeeTeam(email) ? (['team'] as const) : [])] as const) {
      // Uma visão fora do ar não impede achar o item na outra.
      const list = await this.entries(email, mine, fresh, view).catch((e: unknown) => ((error = e), []));
      const found = list.find((e) => e.ref === ref);
      if (found) return found;
    }
    if (error) throw error;
    return undefined;
  }

  /**
   * Papel da pessoa na tarefa: o menor entre o agente do item, o responsável atual e quem recebe de volta. Com a lista
   * "agents" da ACL, basta um deles fora (ou sem nome conhecido) para ela só ver. Tarefa atribuída à própria pessoa é
   * dela (decisão do Igor, 2026-12-15): quem fez o trabalho não conta, só o agente que a ação mexe (o responsável, que
   * o comentário acorda, e quem recebe de volta em "pedir mudanças"); sem nenhum, vale o papel da conta. Pergunta não
   * entra na exceção: responder retoma o agente que perguntou.
   */
  private roleOn(email: string, me: string, entry: Entry, issue: Rec, returnTo: string | undefined): Role {
    const own = str(issue.assigneeUserId) === me;
    // Pergunta continua: a resposta retoma o agente que perguntou, então ele conta mesmo em tarefa da pessoa.
    const ids = [own && entry.kind === 'review' ? undefined : entry.agentId, str(issue.assigneeAgentId), returnTo].filter((id): id is string => !!id);
    // Tarefa entre pessoas (para mim ou pedida por mim): sem agente, vale o papel da conta.
    if (!ids.length) return this.deps.acl.roleOf(email, entry.account, own || entry.kind === 'sent' ? null : undefined);
    const roles = ids.map((id) => this.deps.acl.roleOf(email, entry.account, this.deps.source.agentName(id)));
    const rank: Role[] = ['viewer', 'operator', 'admin'];
    return roles.reduce((a, b) => (rank.indexOf(b) < rank.indexOf(a) ? b : a));
  }

  /** Tarefa atribuída à própria pessoa (specs/006), fora do feed de atenção. */
  private task(raw: Rec, company: { companyId: string; account: string }, me: string): Entry | undefined {
    const id = str(raw.id);
    const to = str(raw.assigneeUserId);
    // Para mim, ou pedida por mim a outra pessoa (sem agente).
    const kind = to === me ? 'task' : to && str(raw.createdByUserId) === me && !str(raw.assigneeAgentId) ? 'sent' : undefined;
    if (!id || !kind) return undefined;
    const ref = opaque(`${company.companyId}|${kind}|${id}`);
    const identifier = str(raw.identifier);
    const prefix = identifier?.split('-')[0];
    const since = Date.parse(str(raw.updatedAt) ?? '');
    return {
      ref,
      kind,
      companyId: company.companyId,
      account: company.account,
      issueId: id,
      href: identifier && prefix ? `/${prefix}/issues/${identifier}` : undefined,
      item: {
        ref,
        kind,
        title: shown(str(raw.title) ?? identifier ?? tr('sem título'), 200),
        account: company.account,
        ...(identifier ? { identifier } : {}),
        ...(Number.isFinite(since) ? { since } : {}),
      },
    };
  }

  /**
   * Visão Equipe de uma pessoa numa empresa: as abertas atribuídas a ela (`held`) e as que ela criou para um agente e
   * ainda não terminaram (`asked`). Só leitura; lida com a chave do administrador. Falha numa pessoa não derruba as outras.
   * ponytail: o limite de TASKS_MAX vale por empresa; com várias empresas, cortar depois de juntar por pessoa.
   */
  private async teamOf(mine: Mine, c: { companyId: string; account: string }, p: { userId: string; name: string }, reads: { ok: number; failed: number }): Promise<Entry[]> {
    const open = 'status=todo,in_progress,blocked,in_review&sortField=updated&sortDir=desc';
    const base = `/companies/${enc(c.companyId)}/issues?`;
    // Cada leitura que falha é contada (a lista sai marcada como incompleta), sem derrubar as outras.
    const read = (path: string) => this.get(mine.call, path).then((d) => (reads.ok++, recs(d)), () => (reads.failed++, [] as Rec[]));
    const held = (await read(`${base}assigneeUserId=${enc(p.userId)}&${open}&limit=${TASKS_MAX}`)).slice(0, TASKS_MAX);
    // ponytail: "tocadas por ela" filtradas por autora (o Paperclip não filtra por quem criou), lendo até TOUCHED_MAX;
    // pedido dela atrás de mais que isso em tarefas tocadas some. Paginar se acontecer.
    const touched = await read(`${base}touchedByUserId=${enc(p.userId)}&${open}&limit=${TOUCHED_MAX}`);
    // No teto, pode haver pedido dela mais atrás: a lista sai marcada como incompleta.
    if (touched.length >= TOUCHED_MAX) reads.failed++;
    const out: Entry[] = [];
    const seen = new Set<string>();
    let asked = 0;
    for (const [kind, raw] of [...held.map((r) => ['held', r] as const), ...touched.map((r) => ['asked', r] as const)]) {
      const id = str(raw.id);
      if (!id || seen.has(id)) continue;
      if (kind === 'held' && str(raw.assigneeUserId) !== p.userId) continue;
      const agentId = str(raw.assigneeAgentId);
      if (kind === 'asked' && (str(raw.createdByUserId) !== p.userId || !agentId || ++asked > TASKS_MAX)) continue;
      seen.add(id);
      const ref = opaque(`${c.companyId}|${kind}|${id}`);
      const identifier = str(raw.identifier);
      const prefix = identifier?.split('-')[0];
      const agent = agentId ? this.deps.source.agentName(agentId) : undefined;
      const since = Date.parse(str(raw.updatedAt) ?? '');
      out.push({
        ref,
        kind,
        ...(agentId ? { agentId } : {}),
        companyId: c.companyId,
        account: c.account,
        issueId: id,
        href: identifier && prefix ? `/${prefix}/issues/${identifier}` : undefined,
        item: {
          ref,
          kind,
          person: p.name,
          title: shown(str(raw.title) ?? identifier ?? tr('sem título'), 200),
          account: c.account,
          ...(identifier ? { identifier } : {}),
          ...(agent ? { agent } : {}),
          ...(Number.isFinite(since) ? { since } : {}),
        },
      });
    }
    return out;
  }

  /** Tarefa concluída da visão "Recentes". */
  private finished(raw: Rec, company: { companyId: string; account: string }, me: string): Entry | undefined {
    const id = str(raw.id);
    if (!id || str(raw.status) !== 'done') return undefined;
    const ref = opaque(`${company.companyId}|done|${id}`);
    const identifier = str(raw.identifier);
    const agentId = str(raw.assigneeAgentId);
    const agent = agentId ? this.deps.source.agentName(agentId) : undefined;
    const since = Date.parse(str(raw.completedAt) ?? str(raw.updatedAt) ?? '');
    const prefix = identifier?.split('-')[0];
    return {
      ref,
      kind: 'done',
      ...(agentId ? { agentId } : {}),
      ...(str(raw.assigneeUserId) === me || str(raw.createdByUserId) === me ? { own: true } : {}),
      companyId: company.companyId,
      account: company.account,
      issueId: id,
      href: identifier && prefix ? `/${prefix}/issues/${identifier}` : undefined,
      item: {
        ref,
        kind: 'done',
        title: shown(str(raw.title) ?? identifier ?? tr('sem título'), 200),
        account: company.account,
        ...(identifier ? { identifier } : {}),
        ...(agent ? { agent } : {}),
        ...(Number.isFinite(since) ? { since } : {}),
      },
    };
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
      ...(agentId ? { agentId } : {}),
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

  async list(email: string, view: InboxView = 'mine'): Promise<ActionReply> {
    if (this.limited(`r|${email}`, READS_PER_MIN)) return fail(429, tr('muitas ações em pouco tempo; espere um minuto'));
    const reply = (body: InboxList): ActionReply => ({ status: 200, body });
    try {
      // Sem empresas lidas ainda (início do servidor), a lista sai vazia; a autorização vale por empresa.
      const admin = this.deps.source.companies().length ? this.canSeeTeam(email) : !!this.deps.people && !!this.deps.acl.isAdmin?.(email);
      if (view === 'team' && !admin) return fail(403, tr('só o administrador vê a equipe'));
      const mine = await this.mine(email);
      if (!mine) return reply({ linked: false, items: [], at: this.now() });
      const list = await this.entries(email, mine, false, view);
      const partial = view === 'team' && this.partial.has(email);
      return reply({ linked: true, items: list.map((e) => e.item), at: this.now(), ...(partial ? { partial: true } : {}) });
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
    // Tarefa entre pessoas reatribuída depois da lista: deixa de ser dela (ou de quem pediu).
    if ((entry.kind === 'task' && str(issue.assigneeUserId) !== mine.me) || (entry.kind === 'sent' && str(issue.createdByUserId) !== mine.me)) throw new Upstream(404);
    // Recentes reatribuída depois da lista: confere de novo com o responsável e o autor de agora (lista "agents").
    if (entry.kind === 'done') {
      const agentId = str(issue.assigneeAgentId);
      const own = str(issue.assigneeUserId) === mine.me || str(issue.createdByUserId) === mine.me;
      if (!own && !this.sees(email, agentId ? this.deps.source.agentName(agentId) : undefined)) throw new Upstream(404);
    }
    const comments = recs(await this.get(mine.call, `${path}/comments`))
      .filter((c) => !c.deletedAt)
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const last = [...comments].reverse().find((c) => str(c.authorAgentId));
    const returnTo = str(rec(issue.executionState).returnAssignee ? rec(rec(issue.executionState).returnAssignee).agentId : undefined) ?? str(last?.authorAgentId) ?? str(issue.createdByAgentId);
    const role = this.roleOn(email, mine.me, entry, issue, undefined);
    const actionable = role !== 'viewer' && (entry.kind === 'review' || entry.kind === 'question' || entry.kind === 'done' || entry.kind === 'task' || entry.kind === 'sent');
    // Só quem vai agir precisa saber das perguntas pendentes; para ler, não.
    const interactions = actionable ? recs(await this.get(mine.call, `${path}/interactions`)) : [];
    const interaction = entry.interactionId ? interactions.find((i) => i.id === entry.interactionId) : undefined;
    const status = str(issue.status) ?? '';
    let filesError = false;
    const attached = await this.get(mine.call, `${path}/attachments`).then(recs, () => ((filesError = true), []));
    const linked = new Map<string, string>();
    const description = linkedFiles(typeof issue.description === 'string' ? issue.description : '', linked);
    const bodies = comments.map((c) => linkedFiles(typeof c.body === 'string' ? c.body : '', linked));
    const files = new Map<string, NonNullable<InboxDetail['files']>[number]>();
    for (const a of attached) {
      const id = str(a.id);
      if (!id || !ATTACHMENT_ID.test(id)) continue;
      const size = typeof a.byteSize === 'number' ? a.byteSize : undefined;
      files.set(id, { id, name: shown(cleanName(a.originalFilename), 200), ...(size ? { size } : {}), open: opensInBrowser(str(a.contentType)) });
    }
    // Citado de outra tarefa: o nome é o do link e o tipo só se sabe ao baixar; o que não dá para mostrar baixa.
    // O link não diz de que empresa é: só vale quando tudo o que a chave alcança está liberado para a pessoa.
    const set = this.deps.acl.accountsOf(email);
    const reach = this.deps.source.companies();
    const trusted = !!set && [...mine.companies].every((id) => reach.some((c) => c.companyId === id && allows(set, c.account)));
    for (const [id, label] of trusted ? linked : []) if (!files.has(id)) files.set(id, { id, name: shown(cleanName(label), 200), open: true });
    const rev = hash(status, String(issue.assigneeAgentId), String(issue.assigneeUserId), String(issue.updatedAt), String(comments.at(-1)?.id), String(interaction?.status)).slice(0, 16);
    const detail: InboxDetail = {
      ...base,
      status,
      rev,
      description: shown(description, BODY_SHOWN),
      ...(files.size ? { files: [...files.values()] } : {}),
      ...(filesError ? { filesError: true } : {}),
      comments: comments.slice(-COMMENTS_SHOWN).map((c, i) => {
        const agentId = str(c.authorAgentId);
        const own = str(c.authorUserId) === mine.me;
        return {
          author: (agentId && this.deps.source.agentName(agentId)) || str(rec(c.actorProfile).name) || (agentId ? tr('Agente do Paperclip') : tr('pessoa')),
          mine: own,
          at: Date.parse(String(c.createdAt)) || 0,
          body: shown(bodies.slice(-COMMENTS_SHOWN)[i], BODY_SHOWN),
        };
      }),
    };
    if (actionable) {
      // Revisão por política pendente: um comentário pode concluir a tarefa, então só há os botões.
      const policy = rec(issue.executionState).status === 'pending';
      // Tarefa para a pessoa (specs/006): ela mesma conclui.
      if (entry.kind === 'task' && ['todo', 'in_progress', 'blocked'].includes(status)) detail.approve = true;
      if (entry.kind === 'review' && status === 'in_review') {
        detail.approve = true;
        const name = returnTo ? this.deps.source.agentName(returnTo) : undefined;
        // Pedir mudanças devolve a tarefa a esse agente: ele também precisa ser da pessoa.
        if (name && this.roleOn(email, mine.me, entry, issue, returnTo) !== 'viewer') detail.changes = name;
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
      const entry = mine && (await this.find(email, mine, ref, false));
      if (!mine || !entry) return fail(404, tr('este item não está mais esperando por você'));
      return { status: 200, body: (await this.load(email, mine, entry)).detail };
    } catch (e) {
      return e instanceof Upstream ? refused(e.status) : unreachable();
    }
  }

  /** Um arquivo que aparece no item da própria pessoa, baixado com a chave dela. */
  async file(email: string, ref: string, fileId: string): Promise<FileReply> {
    if (this.limited(`r|${email}`, READS_PER_MIN) || this.transfers >= TRANSFERS_MAX) return fail(429, tr('muitas ações em pouco tempo; espere um minuto'));
    this.transfers++;
    try {
      const mine = await this.mine(email);
      const entry = mine && (await this.find(email, mine, ref, false));
      const known = mine && entry && (await this.load(email, mine, entry)).detail.files?.find((f) => f.id === fileId);
      if (!mine || !known) return fail(404, tr('este arquivo não está mais disponível'));
      const r = await mine.files.download(fileId);
      if (r.status === 413) return fail(413, tr('o arquivo é grande demais para baixar por aqui; abra no Paperclip'));
      if (!r.bytes) return refused(r.status);
      return { status: 200, body: {}, file: { name: known.name, type: r.type, bytes: r.bytes } };
    } catch (e) {
      return e instanceof Upstream ? refused(e.status) : unreachable();
    } finally {
      this.transfers--;
    }
  }

  async act(req: IncomingMessage, ref: string, verb: InboxVerb, email: string): Promise<ActionReply> {
    if (this.limited(`w|${email}`, WRITES_PER_MIN)) {
      req.resume();
      return fail(429, tr('muitas ações em pouco tempo; espere um minuto'));
    }
    const log = { id: randomUUID(), role: 'viewer' as Role, account: undefined as string | undefined, target: undefined as string | undefined, code: undefined as string | undefined };
    const entry = (result: 'attempt' | 'ok' | 'denied' | 'failed', status: number) =>
      this.deps.audit({ id: log.id, email, role: log.role, kind: `inbox-${verb}`, account: log.account, target: log.target, ...(log.code ? { code: log.code } : {}), result, status });
    const done = (r: ActionReply): ActionReply => {
      entry(r.status < 300 ? 'ok' : r.status < 500 ? 'denied' : 'failed', r.status);
      return r;
    };
    if (forged(req, this.deps.origin)) {
      req.resume();
      return done(fail(403, tr('origem recusada')));
    }
    // Só comentário e pedido de mudanças levam arquivos (corpo grande).
    const heavy = (verb === 'comment' || verb === 'changes') && !(Number(req.headers['content-length'] ?? Infinity) <= LIGHT_BODY);
    if (heavy && this.transfers >= TRANSFERS_MAX) {
      req.resume();
      return done(fail(429, tr('muitas ações em pouco tempo; espere um minuto')));
    }
    if (heavy) this.transfers++;
    try {
      const body = await readJson(req, verb === 'comment' || verb === 'changes' ? UPLOAD_BODY_MAX : undefined);
      if (!body) return done(fail(400, tr('pedido inválido')));
      return done(await this.run(body, ref, verb, email, log, () => entry('attempt', 0)));
    } finally {
      if (heavy) this.transfers--;
    }
  }

  private async run(
    body: Rec,
    ref: string,
    verb: InboxVerb,
    email: string,
    log: { id: string; role: Role; account?: string; target?: string; code?: string },
    attempt: () => boolean,
  ): Promise<ActionReply> {
    if (this.busy.has(ref)) return fail(409, tr('essa ação já está em andamento'));
    this.busy.add(ref);
    try {
      const mine = await this.mine(email);
      if (!mine) return fail(403, tr('sua conta do Paperclip ainda não está ligada ao escritório'));
      // Sem cache: age sobre o que está no Paperclip agora.
      const found = await this.find(email, mine, ref, true);
      if (!found) return fail(404, tr('este item não está mais esperando por você'));
      log.account = found.account;
      log.target = found.issueId;
      const loaded = await this.load(email, mine, found);
      if (body.rev !== loaded.detail.rev) return fail(409, tr('o item mudou; confira antes de agir'));
      // Mesma regra do detalhe: o papel vale para os agentes que a ação mexe (o responsável acorda; em "pedir
      // mudanças", quem recebe de volta assume).
      log.role = this.roleOn(email, mine.me, found, loaded.issue, verb === 'changes' ? loaded.returnTo : undefined);
      if (log.role === 'viewer') return fail(403, tr('seu papel não permite esta ação'));
      const uploads = verb === 'comment' || verb === 'changes' ? uploadsFrom(body.files) : [];
      if (!uploads) return fail(400, tr('arquivos demais ou grandes demais (até 5, 10 MB cada, 20 MB no total)'));
      const draft = text(body.draft, 100);
      if (uploads.length && !draft) return fail(400, tr('pedido inválido'));
      const planned = this.plan(verb, body, loaded, email, log.id, uploads);
      if (!('method' in planned)) return planned;
      // Já gravado (a resposta se perdeu): não sobe os arquivos de novo.
      if (verb === 'comment' && loaded.comments.some((c) => c.clientRequestId === planned.body.clientRequestId)) return { status: 200, body: { ok: true } };
      log.code = planned.code;
      // Sem registro não há ação: grava a tentativa antes de tocar no Paperclip.
      if (!attempt()) return fail(503, tr('o registro de ações está indisponível; nada foi feito'));
      // Arquivo que subiu e não entrou no comentário fica na tarefa: a pessoa precisa saber.
      const sent: string[] = [];
      const partial = (r: ActionReply): ActionReply =>
        sent.length ? { status: r.status, body: { error: `${(r.body as { error: string }).error}. ${tr('o que já subiu ficou anexado à tarefa; reenviar não duplica')}` } } : r;
      try {
        if (uploads.length) {
          const refusal = await this.upload(email, mine, found, draft!, uploads, sent);
          if (refusal) return partial(refusal);
          planned.body.attachmentIds = sent;
          // Os envios demoram: a tarefa pode ter mudado de mãos enquanto isso.
          this.forget(email);
          const now = await this.load(email, mine, found);
          const gone = verb === 'comment' ? !now.detail.comment : now.detail.changes !== loaded.detail.changes;
          if (gone || stateOf(now.issue) !== stateOf(loaded.issue)) return partial(fail(409, tr('o item mudou; confira antes de agir')));
        }
        const r = await mine.call(planned.method, planned.path, planned.body);
        this.forget(email);
        return r.status >= 200 && r.status < 300 ? { status: 200, body: { ok: true } } : partial(refused(r.status));
      } catch (e) {
        return partial(e instanceof Upstream ? refused(e.status) : unreachable());
      }
    } catch (e) {
      return e instanceof Upstream ? refused(e.status) : unreachable();
    } finally {
      this.busy.delete(ref);
    }
  }

  /** Sobe os arquivos e junta os ids em `sent`; devolve a recusa, se houver. */
  private async upload(email: string, mine: Mine, entry: Entry, draft: string, uploads: Upload[], sent: string[]): Promise<ActionReply | undefined> {
    for (const [k, v] of this.uploaded) if (this.now() - v.at > UPLOADED_MS) this.uploaded.delete(k);
    // O que subiu e a resposta se perdeu (ou antes de um reinício): aparece na tarefa, sem comentário.
    const there = recs(await this.get(mine.call, `/issues/${enc(entry.issueId!)}/attachments`));
    for (const file of uploads) {
      const memo = `${email}|${entry.ref}|${draft}|${file.sha}|${file.name}`;
      let id =
        this.uploaded.get(memo)?.id ??
        str(there.find((a) => a.sha256 === file.sha && a.originalFilename === file.name && a.createdByUserId === mine.me && !a.issueCommentId && !sent.includes(String(a.id)))?.id);
      if (!id) {
        const r = await mine.files.upload(entry.companyId, entry.issueId!, file);
        if (r.status === 415 || r.status === 422) return fail(400, tr('o Paperclip não aceitou o arquivo {0} (tipo ou tamanho)', [file.name]));
        if (r.status < 200 || r.status >= 300 || !r.id) return refused(r.status);
        id = r.id;
      }
      this.uploaded.set(memo, { id, at: this.now() });
      if (!sent.includes(id)) sent.push(id);
    }
    return undefined;
  }

  /** A chamada que a ação faz no Paperclip, ou a recusa. */
  private plan(
    verb: InboxVerb,
    body: Rec,
    { entry, issue, detail, returnTo }: Loaded,
    email: string,
    actionId: string,
    uploads: Upload[],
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

    // Comentário só com arquivo vale; pedido de mudanças precisa dizer o que mudar.
    const message = text(body.text, MESSAGE_MAX) ?? (verb === 'comment' && uploads.length && !str(body.text) ? tr('Segue anexo.') : undefined);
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
    const key = stableUuid(email, entry.ref, draft, message, ...uploads.map((f) => `${f.sha}|${f.name}`));
    return { method: 'POST', path: `${path}/comments`, body: { body: `${message}${mark(key)}`, clientRequestId: key }, code: key.slice(0, 8) };
  }

  /** As rotinas das empresas liberadas, com o próximo horário (Agenda). */
  private async routines(email: string, mine: Mine): Promise<{ item: AgendaItem; id: string; companyId: string }[]> {
    const set = this.deps.acl.accountsOf(email);
    const out: { item: AgendaItem; id: string; companyId: string }[] = [];
    for (const c of this.deps.source.companies()) {
      if (!set || !allows(set, c.account) || !mine.companies.has(c.companyId)) continue;
      for (const r of recs(await this.get(mine.call, `/companies/${enc(c.companyId)}/routines`))) {
        const id = str(r.id);
        const status = str(r.status);
        if (!id || (status !== 'active' && status !== 'paused')) continue;
        const schedules = recs(r.triggers).filter((t) => t.kind === 'schedule' && t.enabled !== false);
        const paused = status === 'paused';
        // Uma linha por horário; pausada (ou sem horário), uma só.
        const timed = paused ? [] : schedules.filter((t) => Number.isFinite(Date.parse(str(t.nextRunAt) ?? '')));
        for (const trigger of timed.length ? timed : schedules.slice(0, 1)) {
          const next = paused ? NaN : Date.parse(str(trigger.nextRunAt) ?? '');
          const agentId = str(r.assigneeAgentId);
          const office = agentId && this.deps.source.target(`paperclip:${agentId}`) ? `paperclip:${agentId}` : undefined;
          const agent = agentId ? this.deps.source.agentName(agentId) : undefined;
          const last = rec(r.lastRun);
          const lastAt = Date.parse(str(last.completedAt) ?? str(last.triggeredAt) ?? '');
          const ref = opaque(`${c.companyId}|routine|${id}|${str(trigger.id) ?? ''}`);
          out.push({
            id,
            companyId: c.companyId,
            item: {
              ref,
              routine: opaque(`${c.companyId}|routine|${id}`),
              title: shown(str(r.title) ?? tr('sem título'), 200),
              account: c.account,
              paused,
              canRun: false,
              ...(agent ? { agent } : {}),
              ...(office ? { agentId: office } : {}),
              ...(Number.isFinite(next) ? { next } : {}),
              ...(str(trigger.cronExpression) ? { cron: shown(trigger.cronExpression, 100) } : {}),
              ...(str(trigger.timezone) ? { timezone: shown(trigger.timezone, 64) } : {}),
              ...(Number.isFinite(lastAt) ? { last: { at: lastAt, ok: !str(last.failureReason) && str(last.status) !== 'failed' } } : {}),
            },
          });
        }
      }
    }
    // As próximas primeiro; pausadas e sem horário no fim. A permissão pode ter mudado durante as leituras.
    return out
      .filter((r) => this.allowedNow(email, r.item.account) && this.sees(email, r.item.agent))
      .map((r) => ((r.item.canRun = this.deps.acl.roleOf(email, r.item.account, r.item.agent) !== 'viewer'), r))
      .sort((a, b) => (a.item.next ?? Infinity) - (b.item.next ?? Infinity));
  }

  async agenda(email: string): Promise<ActionReply> {
    if (this.limited(`r|${email}`, READS_PER_MIN)) return fail(429, tr('muitas ações em pouco tempo; espere um minuto'));
    try {
      const mine = await this.mine(email);
      const body: AgendaList = mine ? { linked: true, items: (await this.routines(email, mine)).map((r) => r.item), at: this.now() } : { linked: false, items: [], at: this.now() };
      return { status: 200, body };
    } catch (e) {
      return e instanceof Upstream ? refused(e.status) : unreachable();
    }
  }

  /** "Rodar agora" numa rotina da Agenda, em nome da pessoa. */
  async runRoutine(req: IncomingMessage, ref: string, email: string): Promise<ActionReply> {
    if (this.limited(`w|${email}`, WRITES_PER_MIN)) {
      req.resume();
      return fail(429, tr('muitas ações em pouco tempo; espere um minuto'));
    }
    const log = { id: randomUUID(), role: 'viewer' as Role, account: undefined as string | undefined, target: undefined as string | undefined };
    const entry = (result: 'attempt' | 'ok' | 'denied' | 'failed', status: number) =>
      this.deps.audit({ id: log.id, email, role: log.role, kind: 'agenda-run', account: log.account, target: log.target, result, status });
    const done = (r: ActionReply): ActionReply => {
      entry(r.status < 300 ? 'ok' : r.status < 500 ? 'denied' : 'failed', r.status);
      return r;
    };
    if (forged(req, this.deps.origin)) {
      req.resume();
      return done(fail(403, tr('origem recusada')));
    }
    const body = await readJson(req);
    const draft = body && text(body.draft, 100);
    if (!draft) return done(fail(400, tr('pedido inválido')));
    try {
      const mine = await this.mine(email);
      if (!mine) return done(fail(403, tr('sua conta do Paperclip ainda não está ligada ao escritório')));
      const found = (await this.routines(email, mine)).find((r) => r.item.ref === ref);
      if (!found) return done(fail(404, tr('esta rotina não está mais na agenda')));
      log.account = found.item.account;
      log.target = found.id;
      log.role = this.deps.acl.roleOf(email, log.account, found.item.agent);
      // Papel antes da trava: quem só lê não segura a rotina de quem pode rodar.
      if (log.role === 'viewer') return done(fail(403, tr('seu papel não permite esta ação')));
      const lock = `routine|${found.id}`;
      if (this.busy.has(lock)) return done(fail(409, tr('essa ação já está em andamento')));
      this.busy.add(lock);
      try {
        // A chave pode ter sido trocada ou desligada durante as leituras: confere antes de escrever.
        const again = await this.mine(email);
        if (!again || again.me !== mine.me || !again.companies.has(found.companyId)) return done(fail(409, tr('o item mudou; confira antes de agir')));
        // A rotina pode ter mudado de responsável durante as leituras: relê e confere o papel no atual.
        const now = (await this.routines(email, again)).find((r) => r.item.ref === ref);
        if (!now || now.item.agentId !== found.item.agentId || !now.item.canRun) return done(fail(409, tr('o item mudou; confira antes de agir')));
        if (!entry('attempt', 0)) return done(fail(503, tr('o registro de ações está indisponível; nada foi feito')));
        // Última conferência, sem espera até o envio: a chave validada continua a da pessoa.
        const file = this.deps.acl.keyFile(email);
        if (file !== again.file || this.deps.paperclip(file)?.key !== again.key) return done(fail(409, tr('o item mudou; confira antes de agir')));
        // A chave vem do clique (`draft`): se a resposta se perder, o reenvio não roda de novo.
        const r = await again.call('POST', `/routines/${enc(found.id)}/run`, { source: 'manual', idempotencyKey: stableUuid(email, found.id, draft) });
        return done(r.status >= 200 && r.status < 300 ? { status: 200, body: { ok: true } } : refused(r.status));
      } finally {
        this.busy.delete(lock);
      }
    } catch (e) {
      return done(e instanceof Upstream ? refused(e.status) : unreachable());
    }
  }

  /**
   * A execução atual (ou a última) de um agente, a partir de `offset` no registro dela. `run` é a referência que a página
   * leu antes: se a execução mudou, a leitura recomeça do início.
   */
  async runLog(email: string, officeId: string, run: string | null, offset: number): Promise<ActionReply> {
    if (this.limited(`r|${email}`, READS_PER_MIN)) return fail(429, tr('muitas ações em pouco tempo; espere um minuto'));
    const set = this.deps.acl.accountsOf(email);
    const target = this.deps.source.target(officeId);
    if (!target || !set || !allows(set, target.account)) return fail(404, tr('agente não encontrado'));
    try {
      const mine = await this.mine(email);
      if (!mine) return { status: 200, body: { linked: false, running: false, events: [], next: 0 } satisfies RunView };
      if (!mine.companies.has(target.companyId)) return fail(404, tr('agente não encontrado'));
      const latest = recs(await this.get(mine.call, `/companies/${enc(target.companyId)}/heartbeat-runs?agentId=${enc(target.agentId)}&limit=1`))[0];
      const id = str(latest?.id);
      if (!latest || !id) return { status: 200, body: { linked: true, running: false, events: [], next: 0 } satisfies RunView };
      const ref = opaque(`${target.companyId}|run|${id}`);
      const continuing = ref === run && Number.isSafeInteger(offset) && offset > 0;
      // Primeira leitura: só o final do registro, a partir do começo de uma linha (alignStartToRecord).
      const size = typeof latest.logBytes === 'number' ? latest.logBytes : Number(latest.logBytes);
      let at = continuing ? offset : Number.isSafeInteger(size) ? Math.max(0, size - LOG_CHUNK) : 0;
      let align = !continuing && at > 0;
      const status = str(latest.status) ?? '';
      const running = status === 'running' || status === 'queued';
      const events: RunView['events'] = [];
      // Atrasado (registro crescendo rápido): até alguns pedaços por pedido.
      for (let i = 0; i < LOG_CHUNKS_MAX; i++) {
        // Alinhado e com um caractere cortado no fim, o tamanho recontado aqui não é o do Paperclip e o início fica
        // incerto: pede de novo um pouco menos (um dos próximos 3 tamanhos termina num caractere inteiro).
        let limit = LOG_CHUNK;
        let log: Record<string, unknown> = {};
        let content = '';
        for (let k = 0; k < 4; k++, limit--) {
          log = rec(await this.get(mine.call, `/heartbeat-runs/${enc(id)}/log?offset=${at}&limitBytes=${limit}${align ? '&alignStartToRecord=true' : ''}`));
          content = typeof log.content === 'string' ? log.content : '';
          if (!align || !content.endsWith('\uFFFD')) break;
        }
        const bytes = new TextEncoder().encode(content).length;
        const full = bytes >= limit;
        let read = readRunLog(content, { final: !running, now: this.now() });
        // Pedaço cheio sem nada lido: o texto segurado vem antes de uma linha maior que o pedaço, que nunca se
        // completa aqui; só então ele vai sem esperar (senão a leitura não anda).
        if (full && !read.consumed) read = readRunLog(content, { final: true });
        mergeRunEvents(events, read.events);
        const end = typeof log.nextOffset === 'number' && Number.isSafeInteger(log.nextOffset) ? log.nextOffset : at + bytes;
        // Alinhado, o Paperclip pode ter pulado o começo: o início é o fim dele menos o que veio.
        const start = align ? (content.endsWith('\uFFFD') ? undefined : end - bytes) : at;
        align = false;
        // Linha maior que o pedaço (ou início incerto): segue do fim do Paperclip; o resto da linha não é JSON e é
        // ignorado no próximo pedido.
        at = start !== undefined && (read.consumed || !full) ? start + read.consumed : end;
        if (!full) break;
      }
      // A permissão pode ter mudado durante as leituras.
      const now = this.deps.acl.accountsOf(email);
      if (!now || !allows(now, target.account)) return fail(404, tr('agente não encontrado'));
      const started = Date.parse(str(latest.startedAt) ?? '');
      const finished = Date.parse(str(latest.finishedAt) ?? '');
      const body: RunView = {
        linked: true,
        run: ref,
        status,
        running,
        ...(Number.isFinite(started) ? { startedAt: started } : {}),
        ...(Number.isFinite(finished) ? { finishedAt: finished } : {}),
        events,
        next: at,
      };
      return { status: 200, body };
    } catch (e) {
      return e instanceof Upstream ? refused(e.status) : unreachable();
    }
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
