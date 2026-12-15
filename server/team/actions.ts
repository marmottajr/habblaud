// Ações do escritório da equipe sobre agentes do Paperclip (specs/002-acoes-equipe/). Toda ação passa por:
// Content-Type JSON + Origin do escritório (CSRF), alvo resolvido no servidor a partir do recorte do usuário, papel na
// conta do agente, trava por (usuário, agente, ação), limite por usuário e por agente, e registro (audit.ts). O texto
// digitado vai só ao Paperclip: nunca ao registro nem ao log.
import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { tr } from '../../shared/i18n';
import { MESSAGE_MAX } from '../../shared/messages';
import type { AgentInfo, PermissionRequestInfo } from '../../shared/types';
import { approvalNeedsAdmin, type PaperclipTarget } from '../sources/paperclip/source';
import type { Decision, PaperclipActions } from '../sources/paperclip/actions';
import { allows, type AccountSet, type Role } from './acl';
import type { Audit } from './audit';

const BODY_MAX = 128 * 1024;
const TEXT_MAX = 4000;
const TITLE_MAX = 200;
const USER_PER_MIN = 30;
const AGENT_PER_MIN = 10;
const ISSUE_REPEAT_MS = 5 * 60_000;
export const hash = (...parts: string[]) => createHash('sha256').update(parts.join('\u0000')).digest('hex');
/** Referência opaca (o id do Paperclip não vai à página). */
export const opaque = (id: string) => hash(id).slice(0, 16);
/** uuid estável para o mesmo envio: o reenvio não duplica no Paperclip (ele guarda a chave). */
export function stableUuid(...parts: string[]): string {
  const h = hash(...parts);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** O que as ações precisam saber do Paperclip (a fonte implementa). */
export interface ActionSource {
  target(officeId: string): PaperclipTarget | undefined;
  approval(id: string): { agentKey: string; type: string } | undefined;
  issueAssignee(issueId: string): Promise<string | undefined>;
  currentIssue(companyId: string, agentId: string): Promise<string | undefined>;
  pendingFor(officeId: string): readonly PermissionRequestInfo[];
  poll(): Promise<void>;
}

export interface ActionDeps {
  source: ActionSource;
  /** As ações com a chave que está no arquivo; undefined = arquivo ilegível ou vazio. Lido a cada ação. */
  paperclip(keyFile: string): PaperclipActions | undefined;
  acl: {
    accountsOf(email: string): AccountSet | undefined;
    roleOf(email: string, account: string | undefined, agent: string | null | undefined): Role;
    canOperate(email: string): boolean;
    keyFile(email: string): string | undefined;
  };
  audit: Audit;
  /** Endereço público do escritório (ex.: https://office.example.com), sem barra final. */
  origin: string;
  now?: () => number;
}

export interface ActionReply {
  status: number;
  body: unknown;
}

type Rec = Record<string, unknown>;
type Kind = 'decision' | 'message' | 'issue' | 'pause' | 'resume' | 'cancel';

const fail = (status: number, error: string): ActionReply => ({ status, body: { error } });

/** Rota de ação desta requisição, ou undefined (não é uma). */
export function actionRoute(path: string): { kind: Kind; id?: string } | undefined {
  if (path === '/api/messages') return { kind: 'message' };
  let m = /^\/api\/permissions\/([^/]+)\/decision$/.exec(path);
  if (m) return { kind: 'decision', id: m[1] };
  m = /^\/api\/team\/agents\/([^/]+)\/(issues|pause|resume|cancel)$/.exec(path);
  if (m) return { kind: m[2] === 'issues' ? 'issue' : (m[2] as Kind), id: m[1] };
  return undefined;
}

export function readJson(req: IncomingMessage, max = BODY_MAX): Promise<Rec | undefined> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= max) chunks.push(c);
    });
    req.on('end', () => {
      if (size > max) return resolve(undefined);
      try {
        const j = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as unknown;
        resolve(j && typeof j === 'object' && !Array.isArray(j) ? (j as Rec) : undefined);
      } catch {
        resolve(undefined);
      }
    });
    req.on('error', () => resolve(undefined));
  });
}

export function text(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t && t.length <= max ? t : undefined;
}

/** Requisição de outro site: form não manda JSON, e o navegador sempre manda o Origin num POST. */
export function forged(req: IncomingMessage, origin: string): boolean {
  const type = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  const site = req.headers['sec-fetch-site'];
  return type !== 'application/json' || req.headers.origin !== origin || (site !== undefined && site !== 'same-origin');
}

export class TeamActions {
  private readonly busy = new Set<string>();
  private readonly hits = new Map<string, number[]>();
  private readonly issues = new Map<string, number>();
  private readonly now: () => number;

  constructor(private readonly deps: ActionDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** A pessoa age em alguma conta? (liga o cartão e a caixa de mensagem na página) */
  canAct(email: string): boolean {
    return !!this.client(email) && this.deps.acl.canOperate(email);
  }

  /** As ações com a chave da própria pessoa, lida na hora: apagar o arquivo revoga. */
  private client(email: string): PaperclipActions | undefined {
    const file = this.deps.acl.keyFile(email);
    return file ? this.deps.paperclip(file) : undefined;
  }

  /**
   * Devolve ao recorte do usuário o que ele pode fazer com este agente. `mine` vem sem pedido nem caixa de mensagem
   * (filterAgent): só quem tem papel ganha, e o pedido só quando o papel decide aquele tipo de aprovação.
   */
  decorate(original: AgentInfo, mine: AgentInfo, email: string): AgentInfo {
    const t = this.deps.source.target(original.id);
    if (!t) return mine;
    // Pessoa da equipe: a lista "agents" não vale (todos mandam tarefa para todos); só "Nova tarefa".
    const role = this.deps.acl.roleOf(email, t.account, t.userId ? null : t.name);
    if (t.userId) return role === 'viewer' || !this.client(email) ? mine : { ...mine, team: { role, paused: false, running: false, person: true } };
    // Sem a própria chave do Paperclip a pessoa só vê: a ação dela não sairia em nome de ninguém.
    if (role === 'viewer' || !this.client(email)) return mine;
    const out: AgentInfo = { ...mine, team: { role, paused: t.paused, running: !!t.runId, ...(t.issueId ? { task: opaque(t.issueId) } : {}), ...(t.runId ? { run: opaque(t.runId) } : {}) } };
    if (t.issueId && !t.paused) out.canMessage = true;
    if (original.permission) {
      // O primeiro que o papel dele decide: uma contratação na frente não esconde do operador a aprovação de rotina.
      const mineToDecide = this.deps.source.pendingFor(original.id).filter((p) => {
        const type = this.deps.source.approval(p.id)?.type;
        return !!type && (role === 'admin' || !approvalNeedsAdmin(type));
      });
      if (mineToDecide.length) out.permission = { ...mineToDecide[0], ...(mineToDecide.length > 1 ? { queued: mineToDecide.length - 1 } : {}) };
    }
    return out;
  }

  private limited(key: string, max: number): boolean {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((x) => t - x < 60_000);
    if (recent.length >= max) return true;
    recent.push(t);
    this.hits.set(key, recent);
    return false;
  }

  async handle(req: IncomingMessage, route: { kind: Kind; id?: string }, email: string): Promise<ActionReply> {
    // Antes de tudo (e sem registro): pedidos recusados em laço não podem encher o registro.
    if (this.limited(`u|${email}`, USER_PER_MIN)) {
      req.resume();
      return fail(429, tr('muitas ações em pouco tempo; espere um minuto'));
    }
    const actionId = randomUUID();
    let role: Role = 'viewer';
    let agentId: string | undefined;
    let account: string | undefined;
    let target: string | undefined;
    let code: string | undefined;
    let choice: string | undefined;
    const entry = (result: 'attempt' | 'ok' | 'denied' | 'failed', status: number) =>
      this.deps.audit({ id: actionId, email, role, kind: route.kind, agentId, account, target, ...(code ? { code } : {}), ...(choice ? { choice } : {}), result, status });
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

    // Alvo: sempre a partir do que a fonte leu do Paperclip; a página manda só o id do pedido ou do personagem.
    let approval: { agentKey: string; type: string } | undefined;
    let id: string | undefined;
    try {
      id = route.id === undefined ? undefined : decodeURIComponent(route.id);
    } catch {
      return done(fail(404, tr('agente não encontrado')));
    }
    if (route.kind === 'decision') {
      approval = id ? this.deps.source.approval(id) : undefined;
      if (!approval) return done(fail(404, tr('Este pedido já foi respondido.')));
      target = id;
      agentId = approval.agentKey;
    } else agentId = route.kind === 'message' ? text(body.agentId, 200) : id;
    const agent = agentId ? this.deps.source.target(agentId) : undefined;
    const set = this.deps.acl.accountsOf(email);
    if (!agent || !set || !allows(set, agent.account)) return done(fail(404, tr('agente não encontrado')));
    account = agent.account;
    role = this.deps.acl.roleOf(email, account, agent.userId ? null : agent.name);
    // Pessoa: só tarefa nova (sem mensagem direta, aprovação, pausa ou cancelamento).
    if (agent.userId && route.kind !== 'issue') return done(fail(404, tr('agente não encontrado')));
    const needsAdmin = route.kind === 'pause' || route.kind === 'resume' || route.kind === 'cancel' || (!!approval && approvalNeedsAdmin(approval.type));
    if (role === 'viewer' || (needsAdmin && role !== 'admin')) return done(fail(403, tr('seu papel não permite esta ação')));

    // Sempre a chave da própria pessoa: o Paperclip registra quem pediu e roda o agente com a conta de IA dela.
    const paperclip = this.client(email);
    if (!paperclip) return done(fail(403, tr('sua conta do Paperclip ainda não está ligada ao escritório')));

    const lock = `${email}|${agentId}|${route.kind}`;
    if (this.busy.has(lock)) return done(fail(409, tr('essa ação já está em andamento')));
    if (this.limited(`a|${agentId}`, AGENT_PER_MIN)) return done(fail(429, tr('muitas ações em pouco tempo; espere um minuto')));
    // Sem registro não há ação: grava a tentativa antes de tocar no Paperclip.
    if (!entry('attempt', 0)) return fail(503, tr('o registro de ações está indisponível; nada foi feito'));
    this.busy.add(lock);
    try {
      const note = (f: { code?: string; choice?: string }) => {
        code = f.code ?? code;
        choice = f.choice ?? choice;
      };
      const reply = await this.run(paperclip, route.kind, body, { email, actionId, agentId: agentId as string, agent, approvalId: target, note });
      void this.deps.source.poll();
      return done(reply);
    } catch {
      return done(fail(502, tr('o Paperclip não respondeu; confira lá antes de repetir')));
    } finally {
      this.busy.delete(lock);
    }
  }

  private async run(
    p: PaperclipActions,
    kind: Kind,
    body: Rec,
    c: { email: string; actionId: string; agentId: string; agent: PaperclipTarget; approvalId?: string; note: (f: { code?: string; choice?: string }) => void },
  ): Promise<ActionReply> {
    const refused = (status: number) => {
      if (status === 401) return fail(403, tr('sua chave do Paperclip não vale mais: ligue a conta de novo'));
      if (status === 403) return fail(403, tr('sua conta do Paperclip não tem permissão para isto'));
      return fail(status === 409 || status === 422 ? 409 : 502, tr('o Paperclip recusou a ação (HTTP {0})', [status]));
    };
    const ok = (status: number) => status >= 200 && status < 300;
    // O código liga o texto no Paperclip ao registro; tem de ser o mesmo num reenvio (senão o Paperclip recusa).
    const mark = (id: string) => {
      c.note({ code: id.slice(0, 8) });
      return `\n\n— ${tr('via escritório (ação {0})', [id.slice(0, 8)])}`;
    };

    if (kind === 'decision') {
      const behavior = body.behavior;
      const decision: Decision | undefined = behavior === 'allow' ? 'approve' : behavior === 'deny' ? 'reject' : behavior === 'revise' ? 'request-revision' : undefined;
      const note = body.message === undefined || body.message === '' ? undefined : text(body.message, MESSAGE_MAX);
      if (!decision || (body.message && !note)) return fail(400, tr('pedido inválido'));
      c.note({ choice: decision });
      const r = await p.decide(c.approvalId as string, decision, note ? `${note}${mark(c.actionId)}` : undefined);
      if (!ok(r.status)) return refused(r.status);
      // O Paperclip devolve a aprovação como ficou: outra pessoa pode ter respondido antes com outra decisão.
      const now = (r.data as Rec | undefined)?.status;
      const expected = decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'revision_requested';
      if (typeof now === 'string' && now !== expected) return fail(409, tr('Este pedido já foi respondido.'));
      return { status: 200, body: { ok: true } };
    }

    if (kind === 'message') {
      const message = text(body.text, MESSAGE_MAX);
      if (!message) return fail(400, tr('escreva a mensagem (até {0} caracteres)', [MESSAGE_MAX]));
      if (Array.isArray(body.attachments) && body.attachments.length) return fail(400, tr('o Paperclip não recebe anexos por aqui'));
      const issueId = c.agent.issueId;
      const ref = text(body.ref, 100);
      if (!ref) return fail(400, tr('pedido inválido'));
      if (c.agent.paused) return fail(409, tr('o agente está pausado'));
      // Lido na hora: a tarefa em execução é a que a pessoa viu, e é o agente que responde por ela.
      if (!issueId || (await this.deps.source.currentIssue(c.agent.companyId, c.agent.agentId)) !== issueId || (await this.deps.source.issueAssignee(issueId)) !== c.agent.agentId) {
        return fail(409, tr('o agente não está numa tarefa agora: crie uma em "Nova tarefa"'));
      }
      // O rascunho diz para qual tarefa foi escrito: se o agente já passou para outra, a pessoa decide de novo.
      if (body.task !== opaque(issueId)) return { status: 409, body: { error: tr('o agente mudou de tarefa; confira e mande de novo'), code: 'task-changed' } };
      const at = this.now();
      const sent = { status: 201, body: { id: c.actionId, agentId: c.agentId, createdAt: at, updatedAt: at, status: 'delivered' } };
      // A chave vem do rascunho (`ref`): o reenvio dele é o mesmo comentário, mesmo que a resposta tenha se perdido.
      const key = stableUuid(c.email, c.agentId, issueId, ref, message);
      const comment = await p.comment(issueId, `${message}${mark(key)}`, key);
      return ok(comment.status) ? sent : refused(comment.status);
    }

    if (kind === 'issue') {
      const title = text(body.title, TITLE_MAX);
      const description = body.description === undefined || body.description === '' ? '' : text(body.description, TEXT_MAX);
      if (!title || description === undefined) return fail(400, tr('dê um título à tarefa (até {0} caracteres)', [TITLE_MAX]));
      if (c.agent.paused) return fail(409, tr('o agente está pausado'));
      for (const [k, at] of this.issues) if (this.now() - at >= ISSUE_REPEAT_MS) this.issues.delete(k);
      const repeat = hash(c.agentId, title);
      if (this.issues.has(repeat)) return fail(409, tr('essa tarefa acabou de ser criada'));
      // Marcada antes: sem resposta, a tarefa pode ter sido criada, e o reenvio não cria outra.
      this.issues.set(repeat, this.now());
      const r = await p.createIssue(c.agent.companyId, title, `${description}${mark(c.actionId)}`.trim(), c.agent.userId ?? c.agent.agentId, !!c.agent.userId);
      if (!ok(r.status)) {
        if (r.status < 500) this.issues.delete(repeat);
        return refused(r.status);
      }
      return { status: 201, body: { ok: true } };
    }

    if (kind === 'cancel') {
      if (!c.agent.runId) return fail(409, tr('o agente não tem execução em andamento'));
      if (body.run !== opaque(c.agent.runId)) return fail(409, tr('a execução mudou; confira antes de cancelar'));
      const r = await p.cancelRun(c.agent.runId);
      return ok(r.status) ? { status: 200, body: { ok: true } } : refused(r.status);
    }

    const r = kind === 'pause' ? await p.pause(c.agent.agentId) : await p.resume(c.agent.agentId);
    return ok(r.status) ? { status: 200, body: { ok: true } } : refused(r.status);
  }
}
