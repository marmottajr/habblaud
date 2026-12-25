// Read-only Gemini CLI session observer.
import { statSync } from 'node:fs';
import type { AgentStatus, SourceInfo } from '../../../shared/types';
import type { AccountsService, AccountEntry } from '../../accounts/service';
import type { Office, TranscriptSummary } from '../../model/office';
import type { AgentSource } from '../source';
import { FileTail, type TranscriptTail } from '../tail';
import type { TerminalParser } from '../terminal';
import type { ParsedActivity } from '../transcript';
import { detectGeminiAccounts } from './accounts';
import { GeminiIndex, readGeminiHead, readGeminiProjectRoot, readGeminiProjectsMap, type GeminiSessionFile } from './files';
import { GeminiJsonTail, MAX_JSON_SESSION_BYTES } from './json-tail';
import { createGeminiState, geminiProjectDir, parseGeminiLine, type GeminiSignal, type GeminiState } from './session';
import { createGeminiTerminalParser } from './terminal';
import { tr } from '../../../shared/i18n';

const RECENT_MS = 30 * 60_000;
const MISSING_MS = 1_500;
const DEFAULT_TAIL_BYTES = 1024 * 1024;
/** Atividades já mandadas ao escritório lembradas por sessão. */
const SENT_MAX = 20_000;
/** Atividades guardadas enquanto a pasta do projeto não é conhecida. */
const PENDING_MAX = 500;
/** Na primeira leitura de uma sessão, só o que aconteceu há menos disto é novidade para o feed (o resto é histórico). */
const FRESH_MS = 60_000;
const MAIN_ROLE = tr('Agente principal (Gemini)');

export interface GeminiSourceOptions {
  accounts: AccountsService;
  office: Office;
  dirs: string[];
  env?: NodeJS.ProcessEnv;
  home?: string;
  now?: () => number;
  pollMs?: number;
  watch?: boolean;
  tailBytes?: number;
}
interface Account {
  id: string; dir: string; configDir: string; name: string;
  index: GeminiIndex; projects: Map<string, string>;
}
interface Tracked {
  id: string; sessionId: string; account: Account; file: GeminiSessionFile;
  signature: string; state: GeminiState; tail?: TranscriptTail; waitingFor?: string;
  /** Ids das atividades já mandadas: reler uma mensagem (ou o arquivo todo) não as repete no feed. */
  sent: Set<string>;
  /** Lidas e ainda não mandadas: a sessão só entra no escritório quando a pasta do projeto aparece. */
  pending: Array<ParsedActivity & { feed: boolean }>;
  inOffice: boolean; missingSince?: number;
}

export class GeminiSource implements AgentSource {
  readonly provider = 'gemini' as const;
  private readonly now: () => number;
  private readonly accounts: Account[];
  private readonly sessions = new Map<string, Tracked>();
  private timer?: ReturnType<typeof setInterval>;
  constructor(private readonly opts: GeminiSourceOptions) {
    this.now = opts.now ?? Date.now;
    const existing = opts.accounts.allEntries();
    const detected = detectGeminiAccounts(opts.dirs, {
      env: opts.env, home: opts.home,
      taken: { shorts: existing.map((e) => e.detected.short), colors: existing.map((e) => e.detected.color) },
    });
    const entries = opts.accounts.setProviderAccounts('gemini', opts.dirs.map((dir, i) => ({ dir, detected: detected[i] })));
    this.accounts = entries.map((e) => ({
      id: e.id, dir: e.dir, configDir: e.detected.configDir, name: e.detected.name,
      index: new GeminiIndex(e.dir, this.now), projects: readGeminiProjectsMap(e.dir),
    }));
  }
  accountEntries(): readonly AccountEntry[] { return this.opts.accounts.entriesOf('gemini'); }
  start(): void {
    this.opts.office.beginBoot();
    try { this.poll(true); } finally { this.opts.office.endBoot(); }
    this.timer = setInterval(() => this.poll(), this.opts.pollMs ?? 1_500);
    this.timer.unref?.();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); }
  sources(): SourceInfo[] {
    return this.accounts.map((account) => ({
      label: account.id, provider: 'gemini', path: account.configDir,
      sessions: [...this.sessions.values()].filter((s) => s.account === account && s.inOffice).length,
      ok: true,
    }));
  }
  transcriptPathOf(agentId: string): string | undefined {
    const session = this.sessions.get(agentId);
    return session?.inOffice ? session.file.path : undefined;
  }
  terminalParser(agentId: string): TerminalParser | undefined {
    return this.sessions.has(agentId) ? createGeminiTerminalParser() : undefined;
  }
  poll(boot = false): void {
    const now = this.now();
    const seen = new Set<string>();
    for (const account of this.accounts) {
      for (const file of account.index.recentlyModified(RECENT_MS)) {
        const id = `${account.id}:${file.sessionId}`;
        seen.add(id);
        let tracked = this.sessions.get(id);
        if (!tracked) {
          tracked = { id, sessionId: file.sessionId, account, file, signature: '', state: createGeminiState(), sent: new Set(), pending: [], inOffice: false };
          this.sessions.set(id, tracked);
        }
        tracked.file = file;
        delete tracked.missingSince;
        this.sync(tracked, boot);
      }
    }
    for (const [id, session] of this.sessions) {
      if (seen.has(id)) continue;
      session.missingSince ??= now;
      if (!boot && now - session.missingSince < MISSING_MS) continue;
      if (session.inOffice) this.opts.office.closeMain(id);
      this.sessions.delete(id);
    }
  }
  private applySignals(session: Tracked, signals: readonly GeminiSignal[]): void {
    for (const sig of signals) {
      if (sig.type === 'waiting') session.waitingFor = sig.reason;
      else if (sig.type === 'turnStart' || sig.type === 'progress' || sig.type === 'turnEnd') delete session.waitingFor;
    }
  }
  private seedHead(session: Tracked, file: GeminiSessionFile): void {
    const head = readGeminiHead(file);
    if (head.meta) session.state.meta = head.meta;
    if (head.title) session.state.title = head.title;
    if (head.cwd) session.state.cwd = head.cwd;
    session.state.seenPaths = head.seenPaths;
    if (head.model) session.state.model = head.model;
    if (head.firstAt !== undefined) session.state.firstAt = head.firstAt;
  }
  private sync(session: Tracked, boot: boolean): void {
    const { file, account } = session;
    let stat;
    try { stat = statSync(file.path); } catch { return; }
    const signature = `${stat.mtimeMs}:${stat.size}`;
    if (signature === session.signature && session.inOffice) return;
    const activities: ParsedActivity[] = [];
    const json = file.kind === 'gemini-cli-json';
    if (json && stat.size > MAX_JSON_SESSION_BYTES) return;
    // O JSON legado é lido inteiro; do JSONL grande, só o fim (com o título e o projeto tirados do começo).
    const maxTail = json ? Infinity : this.opts.tailBytes ?? DEFAULT_TAIL_BYTES;
    if (!session.tail || session.tail.path !== file.path) {
      session.state = createGeminiState();
      delete session.waitingFor;
      session.tail = json ? new GeminiJsonTail(file.path) : new FileTail(file.path);
      if (stat.size > maxTail) {
        this.seedHead(session, file);
        session.tail.seekTail(maxTail);
      }
    }
    while (true) {
      let chunk;
      try { chunk = session.tail.read(); } catch { return; }
      if (chunk.missing) return;
      if (chunk.reset) {
        // A numeração das atividades sem id continua: recomeçar do zero repetiria ids já mandados.
        session.state = { ...createGeminiState(), seq: session.state.seq };
        delete session.waitingFor;
        if (stat.size > maxTail) {
          this.seedHead(session, file);
          session.tail.seekTail(maxTail);
          continue;
        }
      }
      for (const line of chunk.lines) {
        const res = parseGeminiLine(session.state, line, { idPrefix: session.id, now: this.now() });
        this.applySignals(session, res.signals);
        activities.push(...res.activities);
      }
      if (!chunk.more) break;
    }
    const state = session.state;
    // Na primeira leitura da sessão, o que é antigo não é novidade para o feed.
    const first = !session.signature;
    session.signature = signature;
    for (const a of activities) {
      if (session.sent.has(a.activity.id)) continue;
      session.sent.add(a.activity.id);
      if (session.sent.size > SENT_MAX) session.sent.delete(session.sent.values().next().value as string);
      session.pending.push({ ...a, feed: !boot && (!first || this.now() - a.activity.at < FRESH_MS) });
    }
    if (session.pending.length > PENDING_MAX) session.pending.splice(0, session.pending.length - PENDING_MAX);
    const project = readGeminiProjectRoot(account.dir, file.projectHash, account.projects);
    const cwd = geminiProjectDir(state.cwd, project, state.seenPaths);
    if (!cwd) return;
    const active = state.turnOpen && this.now() - stat.mtimeMs < RECENT_MS;
    const status: AgentStatus = !active ? 'idle' : session.waitingFor ? 'waiting' : 'working';
    const waitingFor = status === 'waiting' ? session.waitingFor : undefined;
    if (!session.inOffice) {
      this.opts.office.addMain({
        id: session.id, provider: 'gemini', account: account.id, sessionId: session.sessionId,
        cwd, role: MAIN_ROLE, startedAt: state.firstAt ?? stat.mtimeMs, status, waitingFor,
      });
      session.inOffice = this.opts.office.has(session.id);
    }
    if (!session.inOffice) return;
    const summary: TranscriptSummary = { tasks: state.tasks, stats: { ...state.stats } };
    if (state.title) summary.title = state.title;
    if (state.model) summary.model = state.model;
    if (state.firstAt !== undefined) summary.firstAt = state.firstAt;
    if (state.lastAt !== undefined) summary.lastAt = state.lastAt;
    this.opts.office.applyTranscript(session.id, summary);
    for (const { activity, current, feed } of session.pending.splice(0)) {
      this.opts.office.addActivity(session.id, activity, current, { feed });
    }
    // Depois das atividades: o "Concluiu" vem depois da resposta, e não aparece num turno interrompido.
    this.opts.office.setStatus(session.id, status, waitingFor);
  }
}
