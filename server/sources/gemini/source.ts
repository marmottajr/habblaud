// Read-only Gemini CLI session observer.
import { readFileSync, statSync } from 'node:fs';
import type { AgentStatus, SourceInfo } from '../../../shared/types';
import type { AccountsService, AccountEntry } from '../../accounts/service';
import type { Office, TranscriptSummary } from '../../model/office';
import type { AgentSource } from '../source';
import type { TerminalParser } from '../terminal';
import { detectGeminiAccounts } from './accounts';
import { GeminiIndex, MAX_JSON_SESSION_BYTES, readGeminiProjectRoot, readGeminiProjectsMap, type GeminiSessionFile } from './files';
import { createGeminiState, inferWorkspacePath, normalizeGeminiWorkspace, parseGeminiJsonSession, parseGeminiLine, type GeminiState } from './session';
import { createGeminiTerminalParser } from './terminal';
import { tr } from '../../../shared/i18n';

const RECENT_MS = 30 * 60_000;
const MISSING_MS = 1_500;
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
  signature: string; state: GeminiState; inOffice: boolean; missingSince?: number;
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
          tracked = { id, sessionId: file.sessionId, account, file, signature: '', state: createGeminiState(), inOffice: false };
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
  private sync(session: Tracked, boot: boolean): void {
    const { file, account } = session;
    let stat;
    try { stat = statSync(file.path); } catch { return; }
    const signature = `${stat.mtimeMs}:${stat.size}`;
    if (signature === session.signature && session.inOffice) return;
    if (stat.size > MAX_JSON_SESSION_BYTES) return;
    let raw: string;
    try { raw = readFileSync(file.path, 'utf8'); } catch { return; }
    const state = createGeminiState();
    const activities = [];
    if (file.kind === 'gemini-cli-json') {
      activities.push(...parseGeminiJsonSession(state, raw, { idPrefix: session.id, now: this.now() }).activities);
    } else {
      for (const line of raw.split('\n')) activities.push(...parseGeminiLine(state, line, { idPrefix: session.id, now: this.now() }).activities);
    }
    session.state = state;
    session.signature = signature;
    const project = readGeminiProjectRoot(account.dir, file.projectHash, account.projects);
    const cwd = (state.cwd ? normalizeGeminiWorkspace(state.cwd) : undefined) ?? (project ? normalizeGeminiWorkspace(project) : undefined) ?? inferWorkspacePath(state.seenPaths);
    if (!cwd) return;
    const status: AgentStatus = state.turnOpen && this.now() - stat.mtimeMs < RECENT_MS ? 'working' : 'idle';
    if (!session.inOffice) {
      this.opts.office.addMain({
        id: session.id, provider: 'gemini', account: account.id, sessionId: session.sessionId,
        cwd, role: MAIN_ROLE, startedAt: state.firstAt ?? stat.mtimeMs, status,
      });
      session.inOffice = this.opts.office.has(session.id);
    }
    if (!session.inOffice) return;
    this.opts.office.setStatus(session.id, status);
    const summary: TranscriptSummary = { tasks: state.tasks, stats: { ...state.stats } };
    if (state.title) summary.title = state.title;
    if (state.model) summary.model = state.model;
    if (state.firstAt !== undefined) summary.firstAt = state.firstAt;
    if (state.lastAt !== undefined) summary.lastAt = state.lastAt;
    this.opts.office.applyTranscript(session.id, summary);
    for (const activity of activities) this.opts.office.addActivity(session.id, activity.activity, activity.current, { feed: !boot });
  }
}
