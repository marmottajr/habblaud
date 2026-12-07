// Histórico do terminal do Gemini (o HistoryProvider 'gemini', ver sources/source.ts): as conversas recentes de cada
// conta do Gemini (Antigravity e Gemini CLI, abertas ou encerradas) modificadas nos últimos 7 dias.
import { realpathSync, statSync } from 'node:fs';
import { sep } from 'node:path';
import type { RecentSession } from '../../../shared/types';
import { HISTORY_LIMIT, HISTORY_MAX_AGE_MS } from '../history';
import type { HistoryProvider, HistoryResolveResult } from '../source';
import { encodeCwd } from '../watcher';
import { findT3Root, parseT3ProjectsEnv, readT3Projects } from './accounts';
import {
  GeminiIndex,
  mergeGeminiSessionSummaries,
  parseGeminiSessionsEnv,
  readGeminiHead,
  readGeminiProjectRoot,
  readGeminiProjectsMap,
  type GeminiSessionFile,
  type GeminiSessionSummary,
} from './files';
import { isGeminiSessionId, normalizeGeminiWorkspace } from './session';
import { createGeminiTerminalParser } from './terminal';
import { tr } from '../../../shared/i18n';

export interface GeminiHistoryAccount {
  id: string;
  /** Pasta do Gemini lida por este processo (no Docker, a montada). */
  dir: string;
}

export interface GeminiHistoryOptions {
  accounts: () => readonly GeminiHistoryAccount[];
  openAgentOf: (account: string, sessionId: string) => string | undefined;
  env?: NodeJS.ProcessEnv;
  home?: string;
  now?: () => number;
  maxAgeMs?: number;
  limit?: number;
}

export class GeminiHistory implements HistoryProvider {
  readonly provider = 'gemini' as const;
  private cache = new Map<string, { mtimeMs: number; size: number; title?: string; cwd?: string; firstAt?: number }>();
  private readonly now: () => number;
  private readonly maxAgeMs: number;
  private readonly limit: number;
  private readonly t3Root?: string;
  private readonly projectRoots: Map<string, string>;
  private readonly sessionSummaries: Map<string, GeminiSessionSummary>;
  private readonly hasEnvSessions: boolean;
  private summariesAt = -Infinity;

  constructor(private readonly opts: GeminiHistoryOptions) {
    this.now = opts.now ?? Date.now;
    this.maxAgeMs = opts.maxAgeMs ?? HISTORY_MAX_AGE_MS;
    this.limit = opts.limit ?? HISTORY_LIMIT;
    const env = opts.env ?? process.env;
    const dirs = opts.accounts().map((a) => a.dir);
    this.t3Root = findT3Root(dirs, env, opts.home);
    this.projectRoots = parseT3ProjectsEnv(env.HABBLAUD_T3_PROJECTS);
    if (!this.projectRoots.size && this.t3Root) {
      for (const [k, v] of readT3Projects(this.t3Root)) this.projectRoots.set(k, v);
    }
    this.sessionSummaries = parseGeminiSessionsEnv(env.HABBLAUD_GEMINI_SESSIONS, this.projectRoots);
    this.hasEnvSessions = this.sessionSummaries.size > 0;
    if (!this.hasEnvSessions) this.refreshSummaries(this.now());
  }

  private refreshSummaries(now: number): void {
    if (this.hasEnvSessions) return;
    this.summariesAt = now;
    const dirs = this.opts.accounts().map((a) => a.dir);
    for (const [k, v] of mergeGeminiSessionSummaries(dirs, this.t3Root, this.projectRoots, this.maxAgeMs, now)) {
      this.sessionSummaries.set(k, v);
    }
  }

  hasAccount(account: string): boolean {
    return this.opts.accounts().some((a) => a.id === account);
  }

  async list(): Promise<RecentSession[]> {
    const now = this.now();
    if (!this.hasEnvSessions && now - this.summariesAt >= 10_000) this.refreshSummaries(now);
    const candidates: Array<{ acc: GeminiHistoryAccount; file: GeminiSessionFile; projects: Map<string, string> }> = [];
    for (const acc of this.opts.accounts()) {
      const idx = new GeminiIndex(acc.dir, this.now);
      const projects = readGeminiProjectsMap(acc.dir);
      for (const file of idx.recentlyModified(this.maxAgeMs)) {
        candidates.push({ acc, file, projects });
      }
    }
    candidates.sort((a, b) => b.file.mtimeMs - a.file.mtimeMs);
    const picked = candidates.slice(0, this.limit);
    const keep = new Set(picked.map((c) => c.file.path));
    for (const path of this.cache.keys()) if (!keep.has(path)) this.cache.delete(path);

    const out: RecentSession[] = [];
    for (const { acc, file, projects } of picked) {
      const summary = this.sessionSummaries.get(file.sessionId);
      let cached = this.cache.get(file.path);
      if (!cached || cached.mtimeMs !== file.mtimeMs || cached.size !== file.size) {
        const head = readGeminiHead(file, this.projectRoots);
        const root = file.projectHash ? readGeminiProjectRoot(acc.dir, file.projectHash, projects) : undefined;
        const rawCwd = head.cwd ?? root ?? summary?.cwd;
        cached = {
          mtimeMs: file.mtimeMs,
          size: file.size,
          title: head.title ?? summary?.title,
          cwd: rawCwd ? (normalizeGeminiWorkspace(rawCwd, this.projectRoots) ?? rawCwd) : undefined,
          firstAt: head.firstAt,
        };
        this.cache.set(file.path, cached);
      }
      const agentId = this.opts.openAgentOf(acc.id, file.sessionId);
      const cwd = cached.cwd ?? (summary?.cwd ? (normalizeGeminiWorkspace(summary.cwd, this.projectRoots) ?? summary.cwd) : undefined);
      const r: RecentSession = {
        account: acc.id,
        provider: 'gemini',
        sessionId: file.sessionId,
        projectDir: cwd ? encodeCwd(cwd) : file.variant,
        lastAt: file.mtimeMs,
        size: file.size,
        open: !!agentId,
      };
      if (cwd) r.project = cwd;
      const title = summary?.taskTitle ?? cached.title ?? summary?.title;
      if (title) r.title = title;
      if (cached.firstAt !== undefined) r.firstAt = cached.firstAt;
      if (agentId) r.agentId = agentId;
      out.push(r);
    }
    return out.sort((a, b) => b.lastAt - a.lastAt);
  }

  resolve(account: string, sessionId: string): HistoryResolveResult {
    if (!isGeminiSessionId(sessionId)) return { status: 400, error: tr('id de sessão inválido') };
    const acc = this.opts.accounts().find((a) => a.id === account);
    if (!acc) return { status: 404, error: tr('conta desconhecida') };
    let root: string;
    try {
      root = realpathSync(acc.dir);
    } catch {
      return { status: 404, error: tr('sessão não encontrada') };
    }
    const idx = new GeminiIndex(acc.dir, this.now);
    idx.scanAll();
    const hit = idx.find(sessionId);
    if (!hit) return { status: 404, error: tr('sessão não encontrada') };
    try {
      const real = realpathSync(hit.path);
      if (!real.startsWith(root + sep)) return { status: 404, error: tr('sessão não encontrada') };
      if (!statSync(real).isFile()) return { status: 404, error: tr('sessão não encontrada') };
      return { path: real, createParser: createGeminiTerminalParser };
    } catch {
      return { status: 404, error: tr('sessão não encontrada') };
    }
  }
}
