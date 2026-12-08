// Recent Gemini CLI conversations; reads only session files and project metadata.
import { realpathSync, statSync } from 'node:fs';
import { sep } from 'node:path';
import type { RecentSession } from '../../../shared/types';
import { HISTORY_LIMIT, HISTORY_MAX_AGE_MS } from '../history';
import type { HistoryProvider, HistoryResolveResult } from '../source';
import { encodeCwd } from '../watcher';
import { GeminiIndex, readGeminiHead, readGeminiProjectRoot, readGeminiProjectsMap } from './files';
import { isGeminiSessionId, normalizeGeminiWorkspace } from './session';
import { createGeminiTerminalParser } from './terminal';
import { tr } from '../../../shared/i18n';

export interface GeminiHistoryAccount { id: string; dir: string }
export interface GeminiHistoryOptions {
  accounts: () => readonly GeminiHistoryAccount[];
  openAgentOf: (account: string, sessionId: string) => string | undefined;
  now?: () => number;
  maxAgeMs?: number;
  limit?: number;
  env?: NodeJS.ProcessEnv;
  home?: string;
}
export class GeminiHistory implements HistoryProvider {
  readonly provider = 'gemini' as const;
  private readonly now: () => number;
  constructor(private readonly opts: GeminiHistoryOptions) { this.now = opts.now ?? Date.now; }
  hasAccount(account: string): boolean { return this.opts.accounts().some((a) => a.id === account); }
  async list(): Promise<RecentSession[]> {
    const items: RecentSession[] = [];
    for (const account of this.opts.accounts()) {
      const projects = readGeminiProjectsMap(account.dir);
      const index = new GeminiIndex(account.dir, this.now);
      for (const file of index.recentlyModified(this.opts.maxAgeMs ?? HISTORY_MAX_AGE_MS)) {
        const head = readGeminiHead(file);
        const root = readGeminiProjectRoot(account.dir, file.projectHash, projects);
        const cwd = head.cwd ?? (root ? normalizeGeminiWorkspace(root) : undefined);
        const agentId = this.opts.openAgentOf(account.id, file.sessionId);
        const recent: RecentSession = {
          account: account.id, provider: 'gemini', sessionId: file.sessionId,
          projectDir: cwd ? encodeCwd(cwd) : 'gemini-cli', lastAt: file.mtimeMs, size: file.size,
          open: !!agentId,
        };
        if (cwd) recent.project = cwd;
        if (head.title) recent.title = head.title;
        if (head.firstAt !== undefined) recent.firstAt = head.firstAt;
        if (agentId) recent.agentId = agentId;
        items.push(recent);
      }
    }
    return items.sort((a, b) => b.lastAt - a.lastAt).slice(0, this.opts.limit ?? HISTORY_LIMIT);
  }
  resolve(account: string, sessionId: string): HistoryResolveResult {
    if (!isGeminiSessionId(sessionId)) return { status: 400, error: tr('id de sessão inválido') };
    const entry = this.opts.accounts().find((a) => a.id === account);
    if (!entry) return { status: 404, error: tr('conta desconhecida') };
    try {
      const root = realpathSync(entry.dir);
      const index = new GeminiIndex(entry.dir, this.now);
      index.scanAll();
      const file = index.find(sessionId);
      if (!file) return { status: 404, error: tr('sessão não encontrada') };
      const path = realpathSync(file.path);
      if (!path.startsWith(root + sep) || !statSync(path).isFile()) return { status: 404, error: tr('sessão não encontrada') };
      return { path, createParser: createGeminiTerminalParser };
    } catch { return { status: 404, error: tr('sessão não encontrada') }; }
  }
}
