// Agentes do Paperclip no escritório (modo equipe). Os agentes do Paperclip não gravam sessões do Claude Code em
// disco (cada execução vai para o log interno do Paperclip), então a fonte lê a API dele, só com GET:
//   GET /api/companies                          empresas que a chave enxerga
//   GET /api/companies/:id/agents               agentes (name, role, title, status)
//   GET /api/companies/:id/live-runs            execuções em andamento (agentId, issueId, status)
//   GET /api/issues/:id                         título da issue da execução (cache por empresa+issue)
//   GET /api/companies/:id/approvals            aprovações pendentes (viram o pedido do agente que as abriu)
//
// Cada agente vira um personagem com o nome e o cargo do Paperclip, numa sala por empresa (caminho virtual
// /paperclip/<companyId>, com o nome da empresa). Ocioso sem execução; trabalhando com uma, mostrando a issue.
// Falha da API: os agentes ficam como estão e o log avisa uma vez por tipo de erro.
import type { AgentStatus, PermissionRequestInfo, SourceInfo } from '../../../shared/types';
import { maskedCut, truncate } from '../../../shared/activity';
import { tr } from '../../../shared/i18n';
import type { AccountsService } from '../../accounts/service';
import type { Office } from '../../model/office';
import type { AgentSource } from '../source';
import { sectorOf, sectorSlug, type Sectors } from './sectors';

/**
 * Cada empresa do Paperclip é uma conta do escritório (a ACL do modo equipe libera por conta): id
 * `paperclip-<prefixo das issues>` em minúsculas (ex.: `paperclip-exp`), ou `paperclip-<id>` sem prefixo.
 */
export function companyAccountId(company: { id: string; issuePrefix?: string }): string {
  const prefix = company.issuePrefix?.toLowerCase().replace(/[^a-z0-9]/g, '');
  return `paperclip-${prefix || company.id}`;
}
const POLL_MS = 10_000;
const TIMEOUT_MS = 5_000;
const MAX_BYTES = 2 * 1024 * 1024;
const GONE = new Set(['terminated', 'archived', 'deleted']);

/** Tipos de aprovação que mexem em quadro de agentes ou dinheiro (e os desconhecidos) ficam só com admin. */
const ROUTINE_TYPES = new Set(['approve_ceo_strategy', 'request_board_approval']);
export function approvalNeedsAdmin(type: string): boolean {
  return !ROUTINE_TYPES.has(type);
}

export interface PaperclipTarget {
  companyId: string;
  agentId: string;
  account: string;
  name: string;
  /** Issue da execução em andamento, quando há. */
  issueId?: string;
  runId?: string;
  paused: boolean;
  /** Pessoa da equipe (não agente): só recebe tarefa nova, atribuída a este usuário do Paperclip. */
  userId?: string;
}

/** Pessoa da equipe com o escritório aberto (server/team/people.ts). */
export interface PaperclipPerson {
  userId: string;
  name: string;
  companyIds: readonly string[];
  sector?: string;
  /** A ACL libera esta conta para a pessoa? */
  allows(account: string): boolean;
}

type Rec = Record<string, unknown>;
export type PaperclipGet = (path: string) => Promise<unknown>;

export interface PaperclipSourceOptions {
  office: Office;
  accounts: AccountsService;
  get: PaperclipGet;
  /** Dá nome à sala de cada empresa (RoomAliases.setDefault). */
  nameRoom: (path: string, name: string) => void;
  warn: (msg: string) => void;
  now?: () => number;
  poll?: boolean;
  /** Com ações ligadas, agente pausado continua no escritório (para dar para retomar). */
  showPaused?: boolean;
  /** Setores (sala de trabalho por setor), relidos a cada rodada; undefined = uma sala por empresa. */
  sectors?: () => Sectors | undefined;
  /** Pessoas que viram boneco (as que estão com o escritório aberto), lidas a cada rodada. */
  people?: () => Promise<readonly PaperclipPerson[]>;
}

/** GET autenticado na API do Paperclip (base sem barra final, ex.: http://127.0.0.1:3100). */
export function createPaperclipGet(base: string, token: string): PaperclipGet {
  return async (path) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${base}/api${path}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: ctl.signal,
        redirect: 'error',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} em ${path.split('/').slice(0, 3).join('/')}`);
      const text = await res.text();
      if (text.length > MAX_BYTES) throw new Error('resposta grande demais');
      return JSON.parse(text) as unknown;
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Resposta tem de ser lista: outra coisa (ex.: objeto de erro com HTTP 200) derruba a rodada em vez de esvaziar o escritório. */
function list(v: unknown, path: string): Rec[] {
  if (!Array.isArray(v)) throw new Error(tr('resposta inesperada em {0}', [path]));
  return v.filter((x): x is Rec => !!x && typeof x === 'object');
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

interface AgentState {
  key: string;
  companyId: string;
  status: AgentStatus;
  name: string;
  role?: string;
  /** Execução em andamento agora. */
  liveRun?: string;
  /** Execução que já virou atividade. */
  runId?: string;
  issueId?: string;
  paused?: boolean;
  /** Sala (caminho virtual) em que o personagem está. */
  room: string;
  /** Pessoa da equipe: o usuário do Paperclip. */
  userId?: string;
}

export class PaperclipSource implements AgentSource {
  readonly provider = 'external' as const;
  private readonly agents = new Map<string, AgentState>();
  private readonly issueTitles = new Map<string, string>();
  private readonly inflight = new Set<string>();
  private readonly retryAt = new Map<string, number>();
  private readonly warned = new Set<string>();
  /** companyId -> id da conta (o que o AccountsService devolveu). */
  private accountOf = new Map<string, string>();
  private accountsKey = '';
  /** Por agente do escritório, da mais antiga para a mais nova. */
  private pending = new Map<string, PermissionRequestInfo[]>();
  private approvals = new Map<string, { agentKey: string; type: string }>();
  private pendingKey = '';
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private ok = false;
  private readonly now: () => number;

  constructor(private readonly opts: PaperclipSourceOptions) {
    this.now = opts.now ?? Date.now;
  }

  start(): Promise<void> {
    if (this.opts.poll !== false) {
      this.timer = setInterval(() => void this.poll(), POLL_MS);
      this.timer.unref?.();
    }
    return this.poll();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  sources(): SourceInfo[] {
    return [{ label: 'paperclip', provider: 'external', path: 'paperclip', sessions: this.agents.size, ok: this.ok }];
  }

  transcriptPathOf(): string | undefined {
    return undefined;
  }

  private warnOnce(kind: string, msg: string): void {
    if (this.warned.has(kind)) return;
    this.warned.add(kind);
    this.opts.warn(msg);
  }

  /** Uma rodada: lê empresas, agentes e execuções e acerta o escritório. Rodadas não se sobrepõem. */
  async poll(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const seen = new Set<string>();
      const pending = new Map<string, PermissionRequestInfo[]>();
      const approvals = new Map<string, { agentKey: string; type: string }>();
      const companies = list(await this.opts.get('/companies'), '/companies').filter((c) => str(c.id));
      this.syncAccounts(companies);
      const sectors = this.opts.sectors?.();
      // Sem as pessoas (falha ao ler as chaves) a rodada segue só com os agentes.
      const people = await (this.opts.people?.() ?? Promise.resolve([])).catch((err: unknown) => {
        this.warnOnce('people', tr('Paperclip: não deu para ler a API ({0}).', [err instanceof Error ? err.message : String(err)]));
        return [] as readonly PaperclipPerson[];
      });
      // ponytail: pessoas lidas em série na rodada (poucas, identidade em cache); separar se a equipe crescer.
      for (const company of companies) {
        const companyId = str(company.id) as string;
        const companyPath = `/paperclip/${companyId}`;
        const companyName = str(company.name) ?? 'Paperclip';
        this.opts.nameRoom(companyPath, truncate(companyName, 40));
        const [agents, runs, asked] = await Promise.all([
          this.opts.get(`/companies/${encodeURIComponent(companyId)}/agents`),
          this.opts.get(`/companies/${encodeURIComponent(companyId)}/live-runs`),
          this.readPending(companyId),
        ]);
        this.readApprovals(asked, pending, approvals);
        const liveByAgent = new Map<string, Rec>();
        for (const run of list(runs, '/live-runs')) {
          const agentId = str(run.agentId);
          if (agentId && (str(run.status) ?? 'running') === 'running') liveByAgent.set(agentId, run);
        }
        for (const a of list(agents, '/agents')) {
          const agentId = str(a.id);
          const name = str(a.name);
          const paused = str(a.status) === 'paused';
          if (!agentId || !name || GONE.has(str(a.status) ?? '') || (paused && !this.opts.showPaused)) continue;
          const key = `paperclip:${agentId}`;
          seen.add(key);
          // Sala do setor (arquivo de setores) ou a da empresa; com mais de uma empresa o nome leva a empresa.
          const sector = sectorOf(sectors, name);
          const roomPath = sector ? `${companyPath}/${sectorSlug(sector)}` : companyPath;
          if (sector) this.opts.nameRoom(roomPath, companies.length > 1 ? `${truncate(companyName, 40 - sector.length - 3)} · ${sector}` : sector);
          this.sync(key, companyId, roomPath, name, str(a.title) ?? str(a.role), liveByAgent.get(agentId), paused, pending.has(key));
        }
        // Pessoas da equipe: uma vez só, na primeira empresa delas que o escritório lê.
        for (const p of people) {
          const key = `person:${p.userId}`;
          // Só numa empresa que a ACL libera para a própria pessoa: lá os colegas mandam tarefa e ela vê nas Pendências.
          if (seen.has(key) || !p.companyIds.includes(companyId) || !p.allows(this.accountOf.get(companyId) ?? companyAccountId({ id: companyId }))) continue;
          seen.add(key);
          const roomPath = p.sector ? `${companyPath}/${sectorSlug(p.sector)}` : companyPath;
          if (p.sector) this.opts.nameRoom(roomPath, companies.length > 1 ? `${truncate(companyName, 40 - p.sector.length - 3)} · ${p.sector}` : p.sector);
          await this.syncPerson(key, companyId, roomPath, p);
        }
      }
      for (const [key] of [...this.agents]) {
        if (!seen.has(key)) {
          this.agents.delete(key);
          this.opts.office.closeMain(key);
        }
      }
      // Pedido de quem não está no escritório não aparece.
      for (const key of [...pending.keys()]) if (!seen.has(key)) pending.delete(key);
      this.pending = pending;
      this.approvals = approvals;
      const pendingKey = [...pending.values()].map((l) => l.map((p) => p.id).join('+')).join(',');
      if (pendingKey !== this.pendingKey) {
        this.pendingKey = pendingKey;
        this.opts.office.markDirty();
      }
      this.ok = true;
      this.warned.delete('poll');
    } catch (err) {
      this.ok = false;
      this.warnOnce('poll', tr('Paperclip: não deu para ler a API ({0}).', [err instanceof Error ? err.message : String(err)]));
    } finally {
      this.running = false;
    }
  }

  /** Falha só nas aprovações não para os agentes: a rodada segue sem cartão para essa empresa. */
  private async readPending(companyId: string): Promise<Rec[]> {
    const path = `/companies/${encodeURIComponent(companyId)}/approvals?status=pending`;
    try {
      return list(await this.opts.get(path), '/approvals');
    } catch (err) {
      this.warnOnce('approvals', tr('Paperclip: não deu para ler a API ({0}).', [err instanceof Error ? err.message : String(err)]));
      return [];
    }
  }

  private readApprovals(rows: Rec[], pending: Map<string, PermissionRequestInfo[]>, approvals: Map<string, { agentKey: string; type: string }>): void {
    const sorted = [...rows].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    for (const row of sorted) {
      const id = str(row.id);
      const by = str(row.requestedByAgentId);
      if (!id || !by || (str(row.status) ?? 'pending') !== 'pending') continue;
      const type = str(row.type) ?? 'unknown';
      const key = `paperclip:${by}`;
      approvals.set(id, { agentKey: key, type });
      const payload = (row.payload && typeof row.payload === 'object' ? row.payload : {}) as Rec;
      const summary = str(payload.title) ?? str(payload.name) ?? str(payload.summary) ?? type;
      const createdAt = Date.parse(String(row.createdAt)) || this.now();
      const queue = pending.get(key) ?? [];
      pending.set(key, queue);
      queue.push({
        id,
        provider: 'external',
        tool: `paperclip:${type}`,
        title: maskedCut(tr('Aprovação: {0}', [type]), 80),
        text: maskedCut(summary, 120),
        icon: '🗳️',
        input: maskedCut(JSON.stringify(payload, null, 2), 4000),
        inputKind: 'json',
        createdAt,
        expiresAt: createdAt + 365 * 86_400_000,
      });
    }
  }

  /** Um pedido por agente (deps.permissions do Office): o mais antigo, com o resto em `queued`. */
  permissions(): ReadonlyMap<string, PermissionRequestInfo> {
    return new Map([...this.pending].map(([k, l]) => [k, l.length > 1 ? { ...l[0], queued: l.length - 1 } : l[0]]));
  }

  /** Todos os pedidos do agente, para cada usuário ver o primeiro que o papel dele decide. */
  pendingFor(officeId: string): readonly PermissionRequestInfo[] {
    return this.pending.get(officeId) ?? [];
  }

  /** Issue da execução em andamento, lida na hora (a última rodada pode estar velha). */
  async currentIssue(companyId: string, agentId: string): Promise<string | undefined> {
    const path = `/companies/${encodeURIComponent(companyId)}/live-runs`;
    const run = list(await this.opts.get(path), '/live-runs').find((r) => str(r.agentId) === agentId && (str(r.status) ?? 'running') === 'running');
    return str(run?.issueId);
  }

  /** A aprovação pendente com este id (a que o cartão mostra ou uma da fila). */
  approval(id: string): { agentKey: string; type: string } | undefined {
    return this.approvals.get(id);
  }

  /** Responsável atual da issue (lido na hora): o comentário acorda ele, não quem só está executando. */
  async issueAssignee(issueId: string): Promise<string | undefined> {
    const issue = (await this.opts.get(`/issues/${encodeURIComponent(issueId)}`)) as Rec | null;
    return str(issue?.assigneeAgentId);
  }

  /** O que as ações precisam saber de um agente do escritório; undefined = não é do Paperclip. */
  target(officeId: string): PaperclipTarget | undefined {
    const s = this.agents.get(officeId);
    if (!s) return undefined;
    const account = this.accountOf.get(s.companyId) ?? companyAccountId({ id: s.companyId });
    // Pessoa: sem agente, execução ou tarefa em andamento para as ações de agente usarem.
    if (s.userId) return { companyId: s.companyId, agentId: '', account, name: s.name, paused: false, userId: s.userId };
    return {
      companyId: s.companyId,
      agentId: officeId.slice('paperclip:'.length),
      account: this.accountOf.get(s.companyId) ?? companyAccountId({ id: s.companyId }),
      name: s.name,
      ...(s.issueId ? { issueId: s.issueId } : {}),
      ...(s.liveRun ? { runId: s.liveRun } : {}),
      paused: !!s.paused,
    };
  }

  /** Empresas lidas e a conta de cada uma (as pendências são por empresa). */
  companies(): { companyId: string; account: string }[] {
    return [...this.accountOf].map(([companyId, account]) => ({ companyId, account }));
  }

  agentName(agentId: string): string | undefined {
    return this.agents.get(`paperclip:${agentId}`)?.name;
  }

  /** Uma conta por empresa; só regrava no AccountsService quando a lista muda. */
  private syncAccounts(companies: Rec[]): void {
    const wanted = companies.map((c) => {
      const id = str(c.id) as string;
      const name = truncate(str(c.name) ?? 'Paperclip', 40);
      return { companyId: id, accountId: companyAccountId({ id, issuePrefix: str(c.issuePrefix) }), name };
    });
    const key = JSON.stringify(wanted);
    if (key === this.accountsKey) return;
    this.accountsKey = key;
    const entries = this.opts.accounts.setProviderAccounts(
      'external',
      wanted.map((w) => ({
        dir: `external:paperclip:${w.companyId}`,
        detected: { id: w.accountId, configDir: `external:paperclip:${w.companyId}`, short: w.name.slice(0, 1).toUpperCase(), name: w.name, color: '#e8c547' },
      })),
    );
    this.accountOf = new Map(wanted.map((w, i) => [w.companyId, entries[i]?.id ?? w.accountId]));
  }

  private sync(key: string, companyId: string, roomPath: string, name: string, role: string | undefined, run: Rec | undefined, paused: boolean, asking: boolean): void {
    const office = this.opts.office;
    let s = this.agents.get(key);
    const status: AgentStatus = asking ? 'waiting' : run ? 'working' : 'idle';
    name = truncate(name, 40);
    role = truncate(role ?? tr('Agente do Paperclip'), 60);
    if (!s || !office.has(key)) {
      s = { key, companyId, status, name, role, room: roomPath };
      this.agents.set(key, s);
      office.addMain({ id: key, provider: 'external', account: this.accountOf.get(companyId) ?? companyAccountId({ id: companyId }), sessionId: key, cwd: roomPath, role, name, startedAt: this.now(), status });
      // Personagem ainda saindo é reaproveitado pelo addMain só com o status novo: o nome e o cargo vão à parte.
      office.setIdentity(key, { name, role });
      // Reaproveitado no período de graça, o personagem pode estar na sala de antes: sem efeito se já está na certa.
      office.moveMain(key, roomPath);
    }
    if (s.room !== roomPath) {
      // Mudou de setor no arquivo: o personagem anda para a sala nova.
      s.room = roomPath;
      office.moveMain(key, roomPath);
    }
    if (s.name !== name || s.role !== role) {
      s.name = name;
      s.role = role;
      office.setIdentity(key, { name, role });
    }
    const liveRun = run ? str(run.id) : undefined;
    const issueId = run ? str(run.issueId) : undefined;
    // Os botões da página dependem disto, mesmo quando o personagem não muda (ex.: pausar um agente ocioso).
    if (s.liveRun !== liveRun || s.issueId !== issueId || !!s.paused !== paused) office.markDirty();
    s.liveRun = liveRun;
    s.issueId = issueId;
    s.paused = paused;
    if (s.liveRun && s.liveRun !== s.runId) this.describeRun(s, companyId, s.liveRun, str(run?.issueId));
    if (s.status !== status) {
      s.status = status;
      office.setStatus(key, status, asking ? tr('aprovação no Paperclip') : undefined);
    }
  }

  /**
   * Boneco de uma pessoa: trabalhando com a tarefa atribuída a ela (em andamento, senão a mais recente a fazer ou
   * bloqueada), ociosa sem nenhuma. Falha ao ler as tarefas deixa como está.
   */
  private async syncPerson(key: string, companyId: string, roomPath: string, p: PaperclipPerson): Promise<void> {
    const office = this.opts.office;
    const name = truncate(p.name, 40);
    const role = tr('Pessoa da equipe');
    let s = this.agents.get(key);
    // Mudou de empresa: outro personagem (a conta é a da empresa, e o recorte de quem vê é por conta).
    if (s && s.companyId !== companyId) {
      this.agents.delete(key);
      office.closeMain(key);
      s = undefined;
    }
    if (!s || !office.has(key)) {
      s = { key, companyId, status: 'idle', name, role, room: roomPath, userId: p.userId };
      this.agents.set(key, s);
      office.addMain({ id: key, provider: 'external', account: this.accountOf.get(companyId) ?? companyAccountId({ id: companyId }), sessionId: key, cwd: roomPath, role, name, startedAt: this.now(), status: 'idle' });
      office.setIdentity(key, { name, role });
      office.moveMain(key, roomPath);
    }
    if (s.room !== roomPath) {
      s.room = roomPath;
      office.moveMain(key, roomPath);
    }
    if (s.name !== name) {
      s.name = name;
      office.setIdentity(key, { name, role });
    }
    let rows: Rec[];
    try {
      const path = `/companies/${encodeURIComponent(companyId)}/issues?assigneeUserId=${encodeURIComponent(p.userId)}&status=in_progress,todo,blocked&sortField=updated&sortDir=desc&limit=20`;
      rows = list(await this.opts.get(path), '/issues');
    } catch {
      return;
    }
    const task = rows.find((r) => str(r.status) === 'in_progress') ?? rows[0];
    const issueId = str(task?.id);
    const status: AgentStatus = issueId ? 'working' : 'idle';
    if (issueId && issueId !== s.issueId) {
      // Id com a hora: voltar a uma tarefa já mostrada (ou reaparecer no escritório) mostra o balão de novo.
      this.opts.office.addActivity(key, { id: `${key}#${issueId}#${this.now()}`, at: this.now(), kind: 'plan', icon: '🗒️', text: truncate(str(task?.title) ?? tr('trabalhando'), 46) }, true);
    }
    s.issueId = issueId;
    if (s.status !== status) {
      s.status = status;
      office.setStatus(key, status);
    }
  }

  /**
   * A execução vira atividade com o título da issue. A consulta da issue roda em segundo plano (não segura a rodada);
   * se falhar, tenta de novo depois de 1 min, enquanto a execução continuar a mesma.
   */
  private describeRun(s: AgentState, companyId: string, runId: string, issueId: string | undefined): void {
    const add = (text: string) => {
      if (this.agents.get(s.key) !== s || s.liveRun !== runId || s.runId === runId) return;
      s.runId = runId;
      this.opts.office.addActivity(s.key, { id: `${s.key}#${runId}`, at: this.now(), kind: 'plan', icon: '🗒️', text: truncate(text, 46) }, true);
    };
    if (!issueId) return add(tr('trabalhando'));
    const k = `${companyId}:${issueId}`;
    const hit = this.issueTitles.get(k);
    if (hit) return add(hit);
    if (this.inflight.has(k) || (this.retryAt.get(k) ?? 0) > this.now()) return;
    this.inflight.add(k);
    this.opts
      .get(`/issues/${encodeURIComponent(issueId)}`)
      .then((issue) => {
        const title = str((issue as Rec | null)?.title);
        if (!title) throw new Error('sem título');
        if (this.issueTitles.size > 500) this.issueTitles.clear();
        this.issueTitles.set(k, title);
        this.retryAt.delete(k);
        add(title);
      })
      .catch(() => this.retryAt.set(k, this.now() + 60_000))
      .finally(() => this.inflight.delete(k));
  }
}
