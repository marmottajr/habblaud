// Fonte de agentes do Gemini (AgentSource 'gemini', ver sources/source.ts): Google Antigravity (2.0 / CLI / IDE /
// ACP) e Gemini CLI, a partir das pastas em ~/.gemini* (ou HABBLAUD_GEMINI_DIRS). Observa as sessões abertas de cada
// conta e alimenta o Office; os eventos dos hooks (GeminiLive, via POST /api/gemini/events) adiantam o que os arquivos
// ainda não contam.
//
// Presença:
// - Antigravity: `presence/<uuid>.lock` (com idade >= LOCK_SETTLE_MS e <= STALE_LOCK_MS, conferida só pela
//   EXISTÊNCIA; nunca flock) OU `brain/<uuid>/.system_generated/logs/transcript.jsonl` modificado nos últimos 30 min;
// - Gemini CLI: `tmp/<projectHash>/chats/session-*.{jsonl,json}` modificado nos últimos 30 min;
// - Hooks (Gemini CLI `settings.json` ou Antigravity `config/hooks.json`): seguram a sessão presente por
//   HOOK_PRESENCE_MS mesmo antes da gravação no arquivo; `SessionEnd` fecha após SESSION_END_GRACE_MS.
import { existsSync, readFileSync, realpathSync, statSync, watch, type FSWatcher } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import type { Activity, AgentStatus, SourceInfo } from '../../../shared/types';
import type { DetectedAccount } from '../../accounts/detect';
import type { AccountEntry, AccountsService } from '../../accounts/service';
import { errMsg, log } from '../../log';
import type { Office, TranscriptSummary } from '../../model/office';
import type { AgentSource } from '../source';
import { FileTail } from '../tail';
import type { TerminalParser } from '../terminal';
import { detectGeminiAccounts, findT3Root, parseT3ProjectsEnv, readT3Projects } from './accounts';
import {
  GeminiIndex,
  MAX_JSON_SESSION_BYTES,
  mergeGeminiSessionSummaries,
  parseGeminiSessionsEnv,
  readAntigravityLocks,
  readGeminiHead,
  readGeminiProjectRoot,
  readGeminiProjectsMap,
  readTitleFromFullTranscript,
  type GeminiLockInfo,
  type GeminiSessionFile,
  type GeminiSessionSummary,
} from './files';
import type { GeminiLive } from './live';
import {
  createGeminiState,
  describeGeminiTool,
  inferWorkspacePath,
  isGeminiSessionId,
  normalizeGeminiWorkspace,
  parseGeminiJsonSession,
  parseGeminiLine,
  type GeminiLineResult,
  type GeminiState,
} from './session';
import { createGeminiTerminalParser } from './terminal';
import { tr } from '../../../shared/i18n';

/** Only session files from the two known layouts may be promoted by a hook hint. */
export function hintedTranscriptKind(root: string, file: string): GeminiSessionFile['kind'] | undefined {
  const parts = relative(root, file).split(sep);
  if (parts[0] === '..' || parts.some((part) => !part || part === '..')) return undefined;
  const brain = parts[0] === 'brain' ? 0 : /^antigravity(?:-(?:acp|cli|ide))?$/.test(parts[0]) && parts[1] === 'brain' ? 1 : -1;
  if (brain >= 0 && parts.length === brain + 5 && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parts[brain + 1]) && parts[brain + 2] === '.system_generated' && parts[brain + 3] === 'logs' && parts[brain + 4] === 'transcript.jsonl') return 'antigravity';
  if (parts.length === 4 && parts[0] === 'tmp' && parts[1] !== '.' && parts[2] === 'chats' && /^session-[^\\/]+\.jsonl?$/.test(parts[3])) return parts[3].endsWith('.jsonl') ? 'gemini-cli-jsonl' : 'gemini-cli-json';
  return undefined;
}

/** Idade mínima da trava `presence/<uuid>.lock` para valer como sessão aberta. */
export const LOCK_SETTLE_MS = 3_000;
/** Trava presente com transcript parado há mais que isto e sem hook: trava velha de crash. */
export const STALE_LOCK_MS = 12 * 3600_000;
/** Sessão sem trava ativa: presença = arquivo modificado nos últimos 30 min. */
export const FALLBACK_RECENT_MS = 30 * 60_000;
/** Um evento de hook segura o agente presente por este tempo. */
export const HOOK_PRESENCE_MS = 60_000;
/** SessionEnd com arquivo ainda recente: fecha depois disto. */
export const SESSION_END_GRACE_MS = 5_000;
/** Tempo que a sessão precisa ficar ausente para ser dada como encerrada. */
const CLOSE_AFTER_MISSING_MS = 1_500;
/** 'working' sem nenhuma escrita nem evento de hook por este tempo: vira 'idle'. */
export const WORKING_QUIET_MS = 30 * 60_000;
/** Atividades guardadas no backlog antes de o agente entrar no escritório. */
const BACKLOG_MAX = 400;
const MAIN_ROLE = tr('Agente principal (Gemini)');

/** Eventos aceitos tanto do Gemini CLI quanto do Google Antigravity. */
const HOOK_EVENTS = new Set([
  // Gemini CLI (settings.json)
  'SessionStart',
  'SessionEnd',
  'BeforeAgent',
  'AfterAgent',
  'BeforeTool',
  'AfterTool',
  'Notification',
  // Google Antigravity (config/hooks.json)
  'PreInvocation',
  'PostInvocation',
  'PreToolUse',
  'PostToolUse',
  'Stop',
]);

export interface GeminiSourceOptions {
  accounts: AccountsService;
  office: Office;
  /** Pastas do Gemini lidas por este processo (no Docker, as montadas), uma por conta. */
  dirs: string[];
  env?: NodeJS.ProcessEnv;
  home?: string;
  now?: () => number;
  pollMs?: number;
  /** Quanto do fim de cada transcript JSONL é lido ao abrir a sessão (padrão 1 MB). */
  tailBytes?: number;
  /** Desliga o fs.watch (testes). */
  watch?: boolean;
}

interface GeminiAccount {
  id: string;
  /** Nome amigável da conta (ex.: "Gemini · conta de exemplo"). */
  name: string;
  /** Pasta lida por este processo. */
  dir: string;
  /** Pasta para exibir (no Docker, a do host). */
  configDir: string;
  index: GeminiIndex;
  locks: Map<string, GeminiLockInfo>;
  recent: Map<string, GeminiSessionFile>;
  recentAt: number;
  projectsMap: Map<string, string>;
  projectsMapAt: number;
  error?: string;
}

interface SessionTracker {
  key: string;
  acc: GeminiAccount;
  sessionId: string;
  file?: GeminiSessionFile;
  nextResolveAt: number;
  tail?: FileTail;
  /** Para `session-*.json` legado: último mtime+size lido. */
  jsonSig?: string;
  state: GeminiState;
  backlog: GeminiLineResult[];
  inOffice: boolean;
  /** True quando o agente entrou numa sala provisória (sem cwd real ainda) e deve migrar assim que descobrir o projeto. */
  roomIsFallback?: boolean;
  hookCwd?: string;
  projectRoot?: string;
  status: AgentStatus;
  statusAt: number;
  waitingFor?: string;
  lastHookAt?: number;
  lastWriteAt?: number;
  endedAt?: number;
  missingSince?: number;
  watcher?: FSWatcher;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function rec(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

export class GeminiSource implements AgentSource, GeminiLive {
  readonly provider = 'gemini' as const;
  private accs: GeminiAccount[] = [];
  private entries: readonly AccountEntry[] = [];
  private detected: DetectedAccount[] = [];
  private sessions = new Map<string, SessionTracker>();
  private dirWatchers = new Map<string, FSWatcher>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private kick: ReturnType<typeof setTimeout> | null = null;
  private lastPollAt = 0;
  private readonly now: () => number;
  private readonly tailBytes: number;
  private readonly useWatch: boolean;
  private readonly t3Root?: string;
  private readonly projectRoots: Map<string, string>;
  private readonly sessionSummaries: Map<string, GeminiSessionSummary>;
  private readonly hasEnvSessions: boolean;
  private summariesAt = -Infinity;
  private stopped = false;

  constructor(private readonly opts: GeminiSourceOptions) {
    this.now = opts.now ?? Date.now;
    this.tailBytes = opts.tailBytes ?? 1024 * 1024;
    this.useWatch = opts.watch ?? true;
    const env = opts.env ?? process.env;
    const existing = opts.accounts.allEntries();
    this.detected = detectGeminiAccounts(opts.dirs, {
      env,
      home: opts.home,
      taken: { shorts: existing.map((e) => e.detected.short), colors: existing.map((e) => e.detected.color) },
    });
    this.t3Root = findT3Root(opts.dirs, env, opts.home);
    this.projectRoots = parseT3ProjectsEnv(env.HABBLAUD_T3_PROJECTS);
    if (!this.projectRoots.size && this.t3Root) {
      for (const [k, v] of readT3Projects(this.t3Root)) this.projectRoots.set(k, v);
    }
    this.sessionSummaries = parseGeminiSessionsEnv(env.HABBLAUD_GEMINI_SESSIONS, this.projectRoots);
    this.hasEnvSessions = this.sessionSummaries.size > 0;
    if (!this.hasEnvSessions) this.refreshSummaries(this.now());
    this.register();
  }

  private refreshSummaries(now: number): void {
    if (this.hasEnvSessions) return;
    this.summariesAt = now;
    for (const [k, v] of mergeGeminiSessionSummaries(this.opts.dirs, this.t3Root, this.projectRoots, 7 * 86_400_000, now)) {
      this.sessionSummaries.set(k, v);
    }
  }

  private register(): void {
    const entries = this.opts.accounts.setProviderAccounts(
      'gemini',
      this.opts.dirs.map((dir, i) => ({ dir, detected: this.detected[i] })),
    );
    this.entries = entries;
    const prev = new Map(this.accs.map((a) => [a.dir, a]));
    this.accs = entries.map((e) => {
      const old = prev.get(e.dir);
      if (old) {
        old.id = e.id;
        old.name = e.detected.name;
        old.configDir = e.detected.configDir;
        return old;
      }
      return {
        id: e.id,
        name: e.detected.name,
        dir: e.dir,
        configDir: e.detected.configDir,
        index: new GeminiIndex(e.dir, this.now),
        locks: new Map(),
        recent: new Map(),
        recentAt: -Infinity,
        projectsMap: new Map(),
        projectsMapAt: -Infinity,
      };
    });
  }

  accountEntries(): readonly AccountEntry[] {
    return this.entries;
  }

  start(): void {
    this.boot();
    this.timer = setInterval(() => this.safePoll(), this.opts.pollMs ?? 1_500);
    this.timer.unref?.();
  }

  boot(): void {
    this.opts.office.beginBoot();
    try {
      for (const acc of this.accs) acc.index.scanAll();
      this.poll(true);
    } finally {
      this.opts.office.endBoot();
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.kick) clearTimeout(this.kick);
    this.timer = null;
    this.kick = null;
    for (const w of this.dirWatchers.values()) w.close();
    this.dirWatchers.clear();
    for (const t of this.sessions.values()) this.unwatch(t);
  }

  sources(): SourceInfo[] {
    return this.accs.map((acc) => {
      let count = 0;
      for (const t of this.sessions.values()) if (t.acc === acc && t.inOffice) count++;
      const info: SourceInfo = { label: acc.id, provider: 'gemini', path: acc.configDir, sessions: count, ok: !acc.error };
      if (acc.error) info.error = acc.error;
      return info;
    });
  }

  transcriptPathOf(agentId: string): string | undefined {
    const t = this.sessions.get(agentId);
    return t?.inOffice ? t.file?.path : undefined;
  }

  terminalParser(agentId: string): TerminalParser | undefined {
    return this.sessions.has(agentId) ? createGeminiTerminalParser() : undefined;
  }

  // ---------------------------------------------------------------- polling

  private safePoll(): void {
    try {
      this.poll(false);
    } catch (err) {
      log.warnOnce(`gemini-poll:${errMsg(err)}`, tr('Gemini: falha no ciclo de leitura: {0}', [errMsg(err)]));
    }
  }

  private schedule(): void {
    if (this.kick || this.stopped) return;
    const wait = Math.max(80, 200 - (this.now() - this.lastPollAt));
    this.kick = setTimeout(() => {
      this.kick = null;
      this.safePoll();
    }, wait);
    this.kick.unref?.();
  }

  poll(boot = false): void {
    const now = (this.lastPollAt = this.now());
    if (!this.hasEnvSessions && now - this.summariesAt >= 15_000) this.refreshSummaries(now);
    const seen = new Set<string>();
    for (const acc of this.accs) {
      if (now - acc.projectsMapAt >= 60_000) {
        acc.projectsMapAt = now;
        acc.projectsMap = readGeminiProjectsMap(acc.dir);
      }
      const present = this.presentSessions(acc, now);
      for (const [sessionId, via] of present) {
        const key = `${acc.id}:${sessionId}`;
        let t = this.sessions.get(key);
        if (!t) {
          if (!this.hasEnvSessions && !this.sessionSummaries.has(sessionId) && now - this.summariesAt >= 2_000) {
            this.refreshSummaries(now);
          }
          t = this.newTracker(acc, sessionId);
          this.sessions.set(key, t);
        }
        try {
          this.syncSession(t, via, now, boot);
        } catch (err) {
          log.warnOnce(`gemini-session:${key}:${errMsg(err)}`, tr('Gemini: sessão {0}: {1}', [key, errMsg(err)]));
        }
        seen.add(key);
      }
    }
    for (const [key, t] of [...this.sessions]) {
      if (seen.has(key)) continue;
      t.missingSince ??= now;
      if (!boot && now - t.missingSince < CLOSE_AFTER_MISSING_MS) continue;
      this.leave(t);
      this.unwatch(t);
      this.sessions.delete(key);
    }
  }

  private presentSessions(acc: GeminiAccount, now: number): Map<string, 'lock' | 'recent' | 'hook'> {
    const out = new Map<string, 'lock' | 'recent' | 'hook'>();

    // 1. Travas presence/<uuid>.lock do Antigravity
    const { locks, presenceDirs } = readAntigravityLocks(acc.dir);
    acc.locks = locks;
    for (const dir of presenceDirs) this.watchDir(dir);
    for (const lock of locks.values()) {
      const known = this.sessions.get(`${acc.id}:${lock.sessionId}`);
      if (now - lock.createdAt < LOCK_SETTLE_MS && !known?.inOffice) continue;
      out.set(lock.sessionId, 'lock');
    }

    // 2. Sessões modificadas recentemente (Antigravity brain/*/transcript.jsonl e Gemini CLI tmp/*/chats/session-*)
    if (now - acc.recentAt >= 3_000) {
      acc.recentAt = now;
      acc.recent = new Map(acc.index.recentlyModified(FALLBACK_RECENT_MS).map((f) => [f.sessionId, f]));
    }
    for (const [sid, file] of acc.recent) {
      if (out.has(sid)) continue;
      const t = this.sessions.get(`${acc.id}:${sid}`);
      const last = Math.max(file.mtimeMs, t?.lastWriteAt ?? 0);
      if (now - last <= FALLBACK_RECENT_MS) out.set(sid, 'recent');
    }

    // 3. Sessões mantidas ativas por evento de hook recente
    for (const t of this.sessions.values()) {
      if (t.acc !== acc || out.has(t.sessionId)) continue;
      if (t.lastHookAt !== undefined && now - t.lastHookAt < HOOK_PRESENCE_MS) out.set(t.sessionId, 'hook');
    }

    return out;
  }

  private newTracker(acc: GeminiAccount, sessionId: string): SessionTracker {
    return {
      key: `${acc.id}:${sessionId}`,
      acc,
      sessionId,
      nextResolveAt: 0,
      state: createGeminiState(),
      backlog: [],
      inOffice: false,
      status: 'idle',
      statusAt: 0,
    };
  }

  private syncSession(t: SessionTracker, via: 'lock' | 'recent' | 'hook', now: number, boot: boolean): void {
    delete t.missingSince;
    if (t.inOffice && !this.opts.office.has(t.key)) t.inOffice = false;
    this.pump(t, boot);
    this.reconcile(t, now, via);
    if (t.inOffice) {
      this.quietCheck(t, now);
      this.opts.office.fillWorkingActivity(t.key);
    }
  }

  private reconcile(t: SessionTracker, now: number, via?: 'lock' | 'recent' | 'hook'): void {
    const want = this.wanted(t, now, via);
    if (!want) {
      if (t.inOffice) this.leave(t);
      return;
    }
    if (!t.inOffice) {
      this.enter(t, now);
      return;
    }
    // Se entrou numa sala provisória (sem projeto ainda) e agora descobriu o projeto real, move o agente.
    if (t.roomIsFallback) {
      const real = this.realCwdOf(t);
      if (real) {
        t.roomIsFallback = false;
        this.opts.office.moveMain(t.key, real);
      }
    }
  }

  private wanted(t: SessionTracker, now: number, via?: 'lock' | 'recent' | 'hook'): boolean {
    const hookRecent = t.lastHookAt !== undefined && now - t.lastHookAt < HOOK_PRESENCE_MS;
    if (t.endedAt !== undefined) {
      const newer = (t.lastHookAt ?? 0) > t.endedAt || (t.lastWriteAt ?? 0) > t.endedAt + 1_000;
      if (newer) delete t.endedAt;
      else if (now - t.endedAt >= SESSION_END_GRACE_MS || via !== 'lock') return false;
    }
    if (!hookRecent && via === 'lock') {
      const lock = t.acc.locks.get(t.sessionId);
      const fileIdle = !t.file || (t.lastWriteAt !== undefined && now - t.lastWriteAt > STALE_LOCK_MS);
      if (lock && now - lock.createdAt > STALE_LOCK_MS && fileIdle) return false;
    }
    // Precisa de um projeto (cwd) ou pelo menos de um arquivo de sessão já lido (com fallback para a variante).
    if (!this.cwdOf(t)) return false;
    return true;
  }

  /** Projeto real da sessão (sem fallback para a pasta de dados). */
  private realCwdOf(t: SessionTracker): string | undefined {
    const norm = (p: string | undefined) => (p ? normalizeGeminiWorkspace(p, this.projectRoots) : undefined);
    const summaryCwd = this.sessionSummaries.get(t.sessionId)?.cwd;
    return (
      norm(t.hookCwd) ??
      norm(t.state.cwd) ??
      norm(t.projectRoot) ??
      inferWorkspacePath(t.state.seenPaths, this.projectRoots) ??
      norm(summaryCwd)
    );
  }

  /** Projeto conhecido da sessão: hook > session meta > .project_root / projects.json > caminhos de ferramentas > resumo > fallback legível. */
  private cwdOf(t: SessionTracker): string | undefined {
    const direct = this.realCwdOf(t);
    if (direct) return direct;
    // Se já há um transcript real com alguma atividade/título, cai numa sala legível (nunca o hash SHA-256)
    // até que o projeto real seja inferido de alguma ferramenta ou hook.
    const sum = this.sessionSummaries.get(t.sessionId);
    if (t.file && (t.state.title || sum?.taskTitle || sum?.title || t.state.firstAt !== undefined)) {
      return t.acc.name || t.file.variant;
    }
    return undefined;
  }

  private enter(t: SessionTracker, now: number): void {
    const real = this.realCwdOf(t);
    const cwd = real ?? this.cwdOf(t);
    if (!cwd) return;
    t.roomIsFallback = !real;
    const office = this.opts.office;
    office.addMain({
      id: t.key,
      provider: 'gemini',
      account: t.acc.id,
      sessionId: t.sessionId,
      cwd,
      role: MAIN_ROLE,
      startedAt: t.state.firstAt ?? now,
      status: t.status,
      waitingFor: t.waitingFor,
    });
    t.inOffice = office.has(t.key);
    if (!t.inOffice) return;
    office.setStatus(t.key, t.status, t.waitingFor);
    this.flushBacklog(t);
    this.applySummary(t);
  }

  private leave(t: SessionTracker): void {
    if (!t.inOffice) return;
    this.opts.office.closeMain(t.key);
    t.inOffice = false;
  }

  // ---------------------------------------------------------------- leitura dos arquivos

  private pump(t: SessionTracker, boot: boolean): void {
    const now = this.now();
    if (now >= t.nextResolveAt) {
      t.nextResolveAt = now + (boot ? 0 : 3_000);
      const found = t.acc.index.find(t.sessionId);
      if (found && (!t.file || !samePath(found.path, t.file.path))) {
        this.load(t, found);
        return;
      }
    }
    if (!t.file) return;

    if (t.file.kind === 'gemini-cli-json') {
      this.pumpJsonSession(t, !boot);
      return;
    }

    if (!t.tail) return;
    for (let i = 0; i < 4; i++) {
      let r;
      try {
        r = t.tail.read();
      } catch (err) {
        log.warnOnce(`gemini-read:${t.key}`, tr('Gemini: sessão {0} ilegível ({1}).', [t.key, errMsg(err)]));
        return;
      }
      if (r.missing) {
        this.unwatch(t);
        delete t.tail;
        delete t.file;
        t.nextResolveAt = 0;
        return;
      }
      t.lastWriteAt = t.tail.mtimeMs;
      if (r.reset) {
        this.load(t, t.file);
        return;
      }
      for (const line of r.lines) this.apply(t, parseGeminiLine(t.state, line, { idPrefix: t.key, now: this.now() }), true);
      if (!t.state.title && t.file.kind === 'antigravity' && r.lines.some((l) => /"type"\s*:\s*"USER_INPUT"/.test(l))) {
        const fullTitle = readTitleFromFullTranscript(t.file.path);
        if (fullTitle) t.state.title = fullTitle;
      }
      if (r.lines.length) this.applySummary(t);
      if (!r.more) break;
    }
  }

  private load(t: SessionTracker, file: GeminiSessionFile): void {
    this.unwatch(t);
    t.file = file;
    delete t.jsonSig;
    if (file.projectHash) {
      t.projectRoot = readGeminiProjectRoot(t.acc.dir, file.projectHash, t.acc.projectsMap);
    }

    if (file.kind === 'gemini-cli-json') {
      delete t.tail;
      t.state = createGeminiState();
      t.backlog = [];
      this.pumpJsonSession(t, false);
      this.settleStatus(t);
      if (t.inOffice) {
        this.flushBacklog(t);
        this.opts.office.setStatus(t.key, t.status, t.waitingFor);
      }
      this.applySummary(t);
      this.watchFile(t, file.path);
      return;
    }

    const head = readGeminiHead(file, this.projectRoots);
    const tail = new FileTail(file.path);
    tail.seekTail(this.tailBytes);
    t.tail = tail;
    t.state = createGeminiState(head.meta);
    if (head.title) t.state.title = head.title;
    if (head.cwd) t.state.cwd = head.cwd;
    if (head.model) t.state.model = head.model;
    if (head.firstAt !== undefined) t.state.firstAt = head.firstAt;
    t.backlog = [];
    for (let i = 0; i < 64; i++) {
      const r = tail.read();
      for (const line of r.lines) this.apply(t, parseGeminiLine(t.state, line, { idPrefix: t.key, now: this.now() }), false);
      if (!r.more) break;
    }
    t.lastWriteAt = tail.mtimeMs;
    this.settleStatus(t);
    if (t.inOffice) {
      this.flushBacklog(t);
      this.opts.office.setStatus(t.key, t.status, t.waitingFor);
    }
    this.applySummary(t);
    this.watchFile(t, file.path);
  }

  /** Relê arquivo monolítico `session-*.json` quando mtime ou tamanho mudam. */
  private pumpJsonSession(t: SessionTracker, live: boolean): void {
    const file = t.file;
    if (!file) return;
    let st;
    try {
      st = statSync(file.path);
    } catch {
      this.unwatch(t);
      delete t.file;
      t.nextResolveAt = 0;
      return;
    }
    if (st.size > MAX_JSON_SESSION_BYTES) return;
    const sig = `${st.mtimeMs}:${st.size}`;
    if (sig === t.jsonSig) return;
    t.jsonSig = sig;
    t.lastWriteAt = st.mtimeMs;
    let raw: string;
    try {
      raw = readFileSync(file.path, 'utf8');
    } catch {
      return;
    }
    const prevCount = t.state.stats.toolCalls;
    const nextState = createGeminiState();
    const res = parseGeminiJsonSession(nextState, raw, { idPrefix: t.key, now: this.now() });
    t.state = nextState;
    if (live && res.activities.length) {
      // Ao reler o JSON inteiro ao vivo, envia só a última atividade se houve avanço.
      const last = res.activities[res.activities.length - 1];
      this.apply(t, { ...res, activities: nextState.stats.toolCalls !== prevCount || !t.inOffice ? [last] : [] }, live);
    } else {
      this.apply(t, res, live);
    }
    this.applySummary(t);
  }

  private settleStatus(t: SessionTracker): void {
    const s = t.state;
    const at = s.lastAt ?? 0;
    if (at < t.statusAt) return;
    let status: AgentStatus = s.turnOpen ? 'working' : 'idle';
    if (status === 'working' && this.now() - Math.max(t.lastWriteAt ?? 0, at) > WORKING_QUIET_MS) status = 'idle';
    t.status = status;
    t.statusAt = at;
    delete t.waitingFor;
  }

  private apply(t: SessionTracker, r: GeminiLineResult, live: boolean): void {
    for (const sig of r.signals) {
      switch (sig.type) {
        case 'turnStart':
          this.decide(t, 'working', r.at, undefined, live);
          break;
        case 'turnEnd':
          this.decide(t, 'idle', r.at, undefined, live);
          break;
        case 'waiting':
          this.decide(t, 'waiting', r.at, sig.reason, live);
          break;
        case 'progress':
          if (t.status === 'waiting') this.decide(t, 'working', r.at, undefined, live);
          break;
        default:
          break;
      }
    }
    if (!live || !t.inOffice) {
      if (r.activities.length) {
        t.backlog.push(r);
        if (t.backlog.length > BACKLOG_MAX) t.backlog.splice(0, t.backlog.length - BACKLOG_MAX);
      }
      return;
    }
    for (const a of r.activities) this.opts.office.addActivity(t.key, a.activity, a.current, { feed: true });
  }

  private flushBacklog(t: SessionTracker): void {
    const backlog = t.backlog;
    t.backlog = [];
    for (const r of backlog) {
      for (const a of r.activities) this.opts.office.addActivity(t.key, a.activity, a.current, { feed: false });
    }
  }

  private decide(t: SessionTracker, status: AgentStatus, at: number, waitingFor: string | undefined, live: boolean): void {
    if (at < t.statusAt) return;
    t.statusAt = at;
    t.status = status;
    if (waitingFor) t.waitingFor = waitingFor;
    else delete t.waitingFor;
    if (live && t.inOffice) this.opts.office.setStatus(t.key, t.status, t.waitingFor);
  }

  private quietCheck(t: SessionTracker, now: number): void {
    if (t.status !== 'working') return;
    const last = Math.max(t.lastWriteAt ?? 0, t.lastHookAt ?? 0, t.statusAt);
    if (now - last > WORKING_QUIET_MS) this.decide(t, 'idle', now, undefined, true);
  }

  private applySummary(t: SessionTracker): void {
    if (!t.inOffice) return;
    const s = t.state;
    const summary: TranscriptSummary = { tasks: s.tasks, stats: { ...s.stats } };
    const sum = this.sessionSummaries.get(t.sessionId);
    const title = sum?.taskTitle ?? s.title ?? sum?.title;
    if (title) summary.title = title;
    if (s.model) summary.model = s.model;
    if (s.firstAt !== undefined) summary.firstAt = s.firstAt;
    if (s.lastAt !== undefined) summary.lastAt = s.lastAt;
    this.opts.office.applyTranscript(t.key, summary);
  }

  // ---------------------------------------------------------------- hooks (GeminiLive)

  applyHookEvent(account: string | undefined, input: Record<string, unknown>): boolean {
    try {
      return this.hookEvent(account, input);
    } catch (err) {
      log.warnOnce(`gemini-hook:${errMsg(err)}`, tr('Gemini: evento de hook ignorado ({0}).', [errMsg(err)]));
      return false;
    }
  }

  private hookEvent(account: string | undefined, input: Record<string, unknown>): boolean {
    // Aceita Gemini CLI (snake_case) e Antigravity (camelCase).
    const event = str(input.hook_event_name) ?? str(input.hookEventName);
    if (!event || !HOOK_EVENTS.has(event)) return false;
    const rawId = str(input.session_id) ?? str(input.conversationId);
    if (!isGeminiSessionId(rawId)) return false;
    const sessionId = /^[0-9a-f-]{36}$/i.test(rawId) ? rawId.toLowerCase() : rawId;
    const transcriptPath = str(input.transcript_path) ?? str(input.transcriptPath);
    const acc = this.accountFor(account, transcriptPath, sessionId);
    if (!acc) return false;
    const now = this.now();
    const workspaces = Array.isArray(input.workspacePaths) ? input.workspacePaths : [];
    const cwd = str(input.cwd) ?? str(workspaces[0]);

    if (event === 'SessionEnd') {
      const t = this.sessions.get(`${acc.id}:${sessionId}`);
      if (!t) return false;
      t.endedAt = now;
      delete t.lastHookAt;
      this.reconcile(t, now);
      this.schedule();
      return true;
    }

    const t = this.touch(acc, sessionId, now, cwd);
    const modelName = str(input.modelName) ?? str(input.model);
    if (modelName && modelName !== 'auto' && !t.state.model) t.state.model = modelName;
    if (transcriptPath) this.hintTranscript(acc, sessionId, transcriptPath);
    this.reconcile(t, now, 'hook');

    switch (event) {
      case 'SessionStart':
        // Abre a sessão no escritório sem forçar 'working' (esperando prompt).
        break;
      case 'BeforeAgent':
      case 'PreInvocation':
      case 'PostInvocation':
      case 'AfterTool':
      case 'PostToolUse':
        this.decide(t, 'working', now, undefined, true);
        break;
      case 'BeforeTool':
      case 'PreToolUse': {
        this.decide(t, 'working', now, undefined, true);
        const tc = rec(input.toolCall);
        const toolName = str(input.tool_name) ?? str(tc?.name) ?? 'ferramenta';
        const toolInput = rec(input.tool_input) ?? rec(tc?.args) ?? {};
        const { desc, tool } = describeGeminiTool(toolName, toolInput);
        const id = str(input.tool_use_id) ?? str(tc?.id);
        const act: Activity = { id: `${t.key}#${id ?? `hook${now.toString(36)}`}`, at: now, ...desc, tool };
        if (t.inOffice) this.opts.office.addActivity(t.key, act, true);
        break;
      }
      case 'Notification': {
        const kind = (str(input.notification_type) ?? '').toLowerCase();
        const reason = kind.includes('permission') || kind.includes('confirm') ? tr('aprovar uma ferramenta') : tr('responder no Gemini');
        this.decide(t, 'waiting', now, reason, true);
        break;
      }
      case 'AfterAgent':
      case 'Stop':
        this.decide(t, 'idle', now, undefined, true);
        break;
      default:
        break;
    }
    this.applySummary(t);
    return true;
  }

  private touch(acc: GeminiAccount, sessionId: string, now: number, cwd: string | undefined): SessionTracker {
    const key = `${acc.id}:${sessionId}`;
    let t = this.sessions.get(key);
    if (!t) {
      t = this.newTracker(acc, sessionId);
      this.sessions.set(key, t);
    }
    t.lastHookAt = now;
    delete t.missingSince;
    if (t.endedAt !== undefined && now > t.endedAt) delete t.endedAt;
    if (cwd) t.hookCwd = cwd;
    if (t.inOffice && !this.opts.office.has(t.key)) t.inOffice = false;
    this.pump(t, false);
    return t;
  }

  private hintTranscript(acc: GeminiAccount, sessionId: string, path: string): void {
    if (!existsSync(path)) return;
    const t = this.sessions.get(`${acc.id}:${sessionId}`);
    try {
      const real = realpathSync(path);
      const root = realpathSync(acc.dir);
      const kind = hintedTranscriptKind(root, real);
      if (!kind) return;
      if (samePath(real, t?.file?.path)) return;
      const variant = kind === 'antigravity' ? 'antigravity' : 'gemini-cli';
      acc.index.hint(sessionId, real, kind, variant);
      const hinted = acc.index.find(sessionId);
      if (t && hinted) this.load(t, hinted);
    } catch {
      // não existe aqui (Docker) ou ainda não foi criado
    }
  }

  private accountFor(account: string | undefined, transcriptPath: string | undefined, sessionId: string): GeminiAccount | undefined {
    const norm = (p: string) => {
      try {
        return resolve(p);
      } catch {
        return p;
      }
    };
    if (account) {
      const byId = this.accs.find((a) => a.id === account);
      if (byId) return byId;
      const abs = norm(account);
      const byDir = this.accs.find((a) => norm(a.dir) === abs || norm(a.configDir) === abs);
      if (byDir) return byDir;
    }
    if (transcriptPath) {
      const p = norm(transcriptPath);
      const byPath = this.accs.find((a) => p.startsWith(norm(a.dir) + sep) || p.startsWith(norm(a.configDir) + sep));
      if (byPath) return byPath;
    }
    const known = this.accs.filter((a) => this.sessions.has(`${a.id}:${sessionId}`));
    if (known.length === 1) return known[0];
    if (account) {
      const byName = this.accs.find((a) => basename(a.dir) === basename(account) || basename(a.configDir) === basename(account));
      if (byName) return byName;
    }
    return this.accs.length === 1 ? this.accs[0] : undefined;
  }

  // ---------------------------------------------------------------- fs.watch

  private watchDir(dir: string): void {
    if (!this.useWatch || this.dirWatchers.has(dir)) return;
    try {
      const w = watch(dir, { persistent: false }, () => this.schedule());
      w.on('error', () => {
        w.close();
        this.dirWatchers.delete(dir);
      });
      this.dirWatchers.set(dir, w);
    } catch {
      // sem suporte: o polling cobre
    }
  }

  private watchFile(t: SessionTracker, path: string): void {
    if (!this.useWatch) return;
    this.unwatch(t);
    try {
      const w = watch(path, { persistent: false }, () => this.schedule());
      w.on('error', () => w.close());
      t.watcher = w;
    } catch {
      // sem suporte: o polling cobre
    }
  }

  private unwatch(t: SessionTracker): void {
    t.watcher?.close();
    delete t.watcher;
  }
}

function samePath(a: string, b: string | undefined): boolean {
  if (b === undefined) return false;
  if (a === b) return true;
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
}
