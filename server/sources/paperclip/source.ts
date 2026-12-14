// Agentes do Paperclip no escritório (modo equipe). Os agentes do Paperclip não gravam sessões do Claude Code em
// disco (cada execução vai para o log interno do Paperclip), então a fonte lê a API dele, só com GET:
//   GET /api/companies                          empresas que a chave enxerga
//   GET /api/companies/:id/agents               agentes (name, role, title, status)
//   GET /api/companies/:id/live-runs            execuções em andamento (agentId, issueId, status)
//   GET /api/issues/:id                         título da issue da execução (cache por empresa+issue)
//
// Cada agente vira um personagem com o nome e o cargo do Paperclip, numa sala por empresa (caminho virtual
// /paperclip/<companyId>, com o nome da empresa). Ocioso sem execução; trabalhando com uma, mostrando a issue.
// Falha da API: os agentes ficam como estão e o log avisa uma vez por tipo de erro.
import type { AgentStatus, SourceInfo } from '../../../shared/types';
import { truncate } from '../../../shared/activity';
import { tr } from '../../../shared/i18n';
import type { AccountsService } from '../../accounts/service';
import type { Office } from '../../model/office';
import type { AgentSource } from '../source';

export const PAPERCLIP_ACCOUNT = 'paperclip';
const POLL_MS = 10_000;
const TIMEOUT_MS = 5_000;
const MAX_BYTES = 2 * 1024 * 1024;
const GONE = new Set(['terminated', 'archived', 'deleted', 'paused']);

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
  if (!Array.isArray(v)) throw new Error(`resposta inesperada em ${path}`);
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
  /** Execução cuja issue já virou atividade (com título). Sem título, tenta de novo na rodada seguinte. */
  runId?: string;
}

export class PaperclipSource implements AgentSource {
  readonly provider = 'external' as const;
  private readonly agents = new Map<string, AgentState>();
  private readonly issueTitles = new Map<string, string>();
  private readonly warned = new Set<string>();
  private account = PAPERCLIP_ACCOUNT;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private ok = false;
  private readonly now: () => number;

  constructor(private readonly opts: PaperclipSourceOptions) {
    this.now = opts.now ?? Date.now;
  }

  start(): Promise<void> {
    const entries = this.opts.accounts.setProviderAccounts('external', [
      { dir: 'external:paperclip', detected: { id: PAPERCLIP_ACCOUNT, configDir: 'external:paperclip', short: 'P', name: 'Paperclip', color: '#e8c547' } },
    ]);
    if (entries[0]) this.account = entries[0].id;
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
    return [{ label: this.account, provider: 'external', path: 'paperclip', sessions: this.agents.size, ok: this.ok }];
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
      for (const company of list(await this.opts.get('/companies'), '/companies')) {
        const companyId = str(company.id);
        if (!companyId) continue;
        const roomPath = `/paperclip/${companyId}`;
        this.opts.nameRoom(roomPath, truncate(str(company.name) ?? 'Paperclip', 40));
        const [agents, runs] = await Promise.all([
          this.opts.get(`/companies/${encodeURIComponent(companyId)}/agents`),
          this.opts.get(`/companies/${encodeURIComponent(companyId)}/live-runs`),
        ]);
        const liveByAgent = new Map<string, Rec>();
        for (const run of list(runs, '/live-runs')) {
          const agentId = str(run.agentId);
          if (agentId && (str(run.status) ?? 'running') === 'running') liveByAgent.set(agentId, run);
        }
        for (const a of list(agents, '/agents')) {
          const agentId = str(a.id);
          const name = str(a.name);
          if (!agentId || !name || GONE.has(str(a.status) ?? '')) continue;
          const key = `paperclip:${agentId}`;
          seen.add(key);
          await this.sync(key, companyId, roomPath, name, str(a.title) ?? str(a.role), liveByAgent.get(agentId));
        }
      }
      for (const [key] of [...this.agents]) {
        if (!seen.has(key)) {
          this.agents.delete(key);
          this.opts.office.closeMain(key);
        }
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

  private async sync(key: string, companyId: string, roomPath: string, name: string, role: string | undefined, run: Rec | undefined): Promise<void> {
    const office = this.opts.office;
    let s = this.agents.get(key);
    const status: AgentStatus = run ? 'working' : 'idle';
    name = truncate(name, 40);
    role = truncate(role ?? tr('Agente do Paperclip'), 60);
    if (!s || !office.has(key)) {
      s = { key, companyId, status, name, role };
      this.agents.set(key, s);
      office.addMain({
        id: key,
        provider: 'external',
        account: this.account,
        sessionId: key,
        cwd: roomPath,
        role,
        name,
        startedAt: this.now(),
        status,
      });
    } else if (s.name !== name || s.role !== role) {
      s.name = name;
      s.role = role;
      office.setIdentity(key, { name, role });
    }
    const runId = run ? str(run.id) : undefined;
    if (runId && runId !== s.runId) {
      const issueId = str(run?.issueId);
      const title = await this.issueTitle(companyId, issueId);
      office.addActivity(key, { id: `${key}#${runId}`, at: this.now(), kind: 'plan', icon: '🗒️', text: truncate(title ?? tr('trabalhando'), 46) }, true, { replace: true });
      // Sem issue não há título a buscar; com issue e sem título (API falhou), tenta de novo na próxima rodada.
      if (title || !issueId) s.runId = runId;
    } else if (!runId) s.runId = undefined;
    if (s.status !== status) {
      s.status = status;
      office.setStatus(key, status);
    }
  }

  private async issueTitle(companyId: string, issueId: string | undefined): Promise<string | undefined> {
    if (!issueId) return undefined;
    const k = `${companyId}:${issueId}`;
    const hit = this.issueTitles.get(k);
    if (hit) return hit;
    try {
      const issue = (await this.opts.get(`/issues/${encodeURIComponent(issueId)}`)) as Rec | null;
      const title = str(issue?.title);
      if (title) {
        if (this.issueTitles.size > 500) this.issueTitles.clear();
        this.issueTitles.set(k, title);
      }
      return title;
    } catch {
      return undefined;
    }
  }
}
