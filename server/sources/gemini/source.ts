// Read-only Gemini CLI session observer.
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { relative, sep } from 'node:path';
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

/** A hook hint may point only to a Gemini CLI session file inside this account. */
export function hintedTranscriptKind(root: string, file: string): GeminiSessionFile['kind'] | undefined {
  const parts = relative(root, file).split(sep);
  if (parts.length !== 4 || parts[0] !== 'tmp' || !parts[1] || parts[1] === '..' || parts[2] !== 'chats') return undefined;
  if (!/^session-[^\\/]+\.jsonl?$/.test(parts[3])) return undefined;
  return parts[3].endsWith('.jsonl') ? 'gemini-cli-jsonl' : 'gemini-cli-json';
}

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
  private readonly ended = new Map<string, number>();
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
        const endedAt = this.ended.get(id);
        if (endedAt !== undefined && file.mtimeMs <= endedAt) continue;
        if (endedAt !== undefined) this.ended.delete(id);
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

  applyHookEvent(accountId: string | undefined, event: Record<string, unknown>): boolean {
    const name = typeof event.hook_event_name === 'string' ? event.hook_event_name : '';
    const sessionId = typeof event.session_id === 'string' ? event.session_id : '';
    if (!['SessionStart', 'SessionEnd', 'BeforeAgent', 'AfterAgent', 'BeforeTool', 'AfterTool', 'Notification'].includes(name) || !sessionId) return false;
    const account = this.accounts.find((a) => a.id === accountId || a.dir === accountId || a.configDir === accountId);
    if (!account) return false;
    const path = typeof event.transcript_path === 'string' ? event.transcript_path : undefined;
    if (path) {
      try {
        const root = realpathSync(account.dir);
        const real = realpathSync(path);
        if (!hintedTranscriptKind(root, real)) return false;
      } catch { return false; }
    }
    const id = `${account.id}:${sessionId}`;
    if (name === 'SessionEnd') {
      this.ended.set(id, this.now());
      const tracked = this.sessions.get(id);
      if (tracked?.inOffice) this.opts.office.closeMain(id);
      this.sessions.delete(id);
      return true;
    }
    this.ended.delete(id);
    let tracked = this.sessions.get(id);
    if (!tracked) {
      const file = account.index.find(sessionId);
      if (!file) return false;
      tracked = { id, sessionId, account, file, signature: '', state: createGeminiState(), inOffice: false };
      this.sessions.set(id, tracked);
      this.sync(tracked, false);
    }
    if (!tracked.inOffice) return false;
    const status: AgentStatus = name === 'Notification' && event.notification_type === 'tool_permission' ? 'waiting' : name === 'AfterAgent' ? 'idle' : 'working';
    this.opts.office.setStatus(id, status);
    return true;
  }
}
