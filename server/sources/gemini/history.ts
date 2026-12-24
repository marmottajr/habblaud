// Recent Gemini CLI conversations; reads only session files and project metadata.
import { realpathSync, statSync } from 'node:fs';
import { sep } from 'node:path';
import type { RecentSession } from '../../../shared/types';
import { HISTORY_LIMIT, HISTORY_MAX_AGE_MS } from '../history';
import type { HistoryProvider, HistoryResolveResult } from '../source';
import { encodeCwd } from '../watcher';
import { GeminiIndex, readGeminiHead, readGeminiProjectRoot, readGeminiProjectsMap, type GeminiHead, type GeminiSessionFile } from './files';
import { isGeminiSessionId, normalizeGeminiDir } from './session';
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
  /** Um índice por conta, reaproveitado entre as chamadas: guarda o id de cada arquivo já lido. */
  private readonly indexes = new Map<string, GeminiIndex>();
  /** Cabeçalho das conversas da última lista, relido só quando o arquivo muda. */
  private heads = new Map<string, { mtimeMs: number; size: number; head: GeminiHead }>();
  /** Cabeçalhos lidos do disco (para testes). */
  reads = 0;
  constructor(private readonly opts: GeminiHistoryOptions) { this.now = opts.now ?? Date.now; }
  hasAccount(account: string): boolean { return this.opts.accounts().some((a) => a.id === account); }
  private indexOf(dir: string): GeminiIndex {
    let index = this.indexes.get(dir);
    if (!index) this.indexes.set(dir, (index = new GeminiIndex(dir, this.now)));
    return index;
  }
  private headOf(file: GeminiSessionFile): GeminiHead {
    const hit = this.heads.get(file.path);
    if (hit && hit.mtimeMs === file.mtimeMs && hit.size === file.size) return hit.head;
    this.reads++;
    return readGeminiHead(file);
  }
  async list(): Promise<RecentSession[]> {
    // O corte vem antes de abrir os arquivos: a ordem só depende da data de modificação.
    const recent = this.opts.accounts()
      .flatMap((account) => this.indexOf(account.dir).recentlyModified(this.opts.maxAgeMs ?? HISTORY_MAX_AGE_MS).map((file) => ({ account, file })))
      .sort((a, b) => b.file.mtimeMs - a.file.mtimeMs)
      .slice(0, this.opts.limit ?? HISTORY_LIMIT);
    const projects = new Map(this.opts.accounts().map((a) => [a.id, readGeminiProjectsMap(a.dir)]));
    const heads: typeof this.heads = new Map();
    const items = recent.map(({ account, file }) => {
      const head = this.headOf(file);
      heads.set(file.path, { mtimeMs: file.mtimeMs, size: file.size, head });
      const root = readGeminiProjectRoot(account.dir, file.projectHash, projects.get(account.id));
      const cwd = head.cwd ?? (root ? normalizeGeminiDir(root) : undefined);
      const agentId = this.opts.openAgentOf(account.id, file.sessionId);
      const item: RecentSession = {
        account: account.id, provider: 'gemini', sessionId: file.sessionId,
        projectDir: cwd ? encodeCwd(cwd) : 'gemini-cli', lastAt: file.mtimeMs, size: file.size,
        open: !!agentId,
      };
      if (cwd) item.project = cwd;
      if (head.title) item.title = head.title;
      if (head.firstAt !== undefined) item.firstAt = head.firstAt;
      if (agentId) item.agentId = agentId;
      return item;
    });
    this.heads = heads;
    return items;
  }
  resolve(account: string, sessionId: string): HistoryResolveResult {
    if (!isGeminiSessionId(sessionId)) return { status: 400, error: tr('id de sessão inválido') };
    const entry = this.opts.accounts().find((a) => a.id === account);
    if (!entry) return { status: 404, error: tr('conta desconhecida') };
    try {
      const root = realpathSync(entry.dir);
      const index = this.indexOf(entry.dir);
      index.scanAll();
      const file = index.find(sessionId);
      if (!file) return { status: 404, error: tr('sessão não encontrada') };
      const path = realpathSync(file.path);
      if (!path.startsWith(root + sep) || !statSync(path).isFile()) return { status: 404, error: tr('sessão não encontrada') };
      return { path, createParser: createGeminiTerminalParser };
    } catch { return { status: 404, error: tr('sessão não encontrada') }; }
  }
}
