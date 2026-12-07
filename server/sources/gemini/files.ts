// Arquivos de uma pasta do Gemini (~/.gemini, GEMINI_CLI_HOME ou pasta de dados do Antigravity) que a fonte lê:
// - Google Antigravity: `antigravity/brain/<uuid>/.system_generated/logs/transcript.jsonl` (e `antigravity-cli/`,
//   `antigravity-ide/`, ou `brain/` direto), mais travas `presence/<uuid>.lock` conferidas só pela EXISTÊNCIA (nunca
//   flock);
// - Gemini CLI: `tmp/<projectHash>/chats/session-*.jsonl` (moderno) e `session-*.json` (legado), além de
//   `tmp/<projectHash>/.project_root` (opcional, caminho do projeto) e `projects.json` (opcional, mapa de projetos).
//
// Privacidade: NUNCA abre `oauth_creds.json`, `google_accounts.json`, `config.json`, `mcp_config.json` nem
// `antigravity_state.pbtxt`. Nos bancos locais (`conversation_summaries.db` e `statev2.sqlite` do T3), lê em modo
// somente leitura APENAS metadados estruturais (`conversation_id`, `workspace_uris`, `title`, `thread_id` e
// `workspace_root`), nunca conteúdo de conversas, FTS nem tokens.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ANTIGRAVITY_DIRS } from './accounts';
import {
  cleanPromptForTitle,
  createGeminiState,
  inferWorkspacePath,
  isGeminiSessionId,
  normalizeGeminiWorkspace,
  parseGeminiJsonSession,
  parseGeminiLine,
  sanitizeGeminiTitle,
  type GeminiMeta,
} from './session';

/** `session-<timestamp>-<id>.jsonl` ou `session-<timestamp>-<id>.json` (Gemini CLI). */
const CLI_SESSION_FILE = /^(session-[^/\\]+)\.(jsonl|json)$/i;
const LOCK_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.lock$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface GeminiSessionFile {
  sessionId: string;
  path: string;
  /** 'antigravity' = transcript.jsonl; 'gemini-cli-jsonl' = session-*.jsonl; 'gemini-cli-json' = session-*.json */
  kind: 'antigravity' | 'gemini-cli-jsonl' | 'gemini-cli-json';
  /** Origem legível (ex.: 'antigravity', 'antigravity-cli', 'antigravity-ide', 'gemini-cli'). */
  variant: string;
  /** Hash da pasta em `tmp/<hash>/chats/`, quando for Gemini CLI. */
  projectHash?: string;
  mtimeMs: number;
  size: number;
}

export interface GeminiLockInfo {
  sessionId: string;
  variant: string;
  createdAt: number;
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Nome de arquivo de chat do Gemini CLI → id e formato (ignora `checkpoint-*.json`). */
export function parseGeminiChatName(name: string): { fileStem: string; jsonl: boolean } | undefined {
  const m = CLI_SESSION_FILE.exec(name);
  if (!m) return undefined;
  return { fileStem: m[1], jsonl: m[2].toLowerCase() === 'jsonl' };
}

/** Raízes Antigravity dentro de `home`: `antigravity`, `antigravity-cli`, `antigravity-ide` e (se tiver `brain/`) o próprio `home`. */
export function antigravityRoots(home: string): Array<{ variant: string; root: string }> {
  const out: Array<{ variant: string; root: string }> = [];
  for (const sub of ANTIGRAVITY_DIRS) {
    const root = join(home, sub);
    if (isDir(join(root, 'brain')) || isDir(join(root, 'presence'))) out.push({ variant: sub, root });
  }
  if (isDir(join(home, 'brain')) || isDir(join(home, 'presence'))) out.push({ variant: 'antigravity', root: home });
  return out;
}

/**
 * Lê as travas `presence/<uuid>.lock` de todas as raízes Antigravity de `home` (só existência + stat; nunca flock).
 * Devolve mapa vazio se nenhuma pasta `presence/` existir.
 */
export function readAntigravityLocks(home: string): { locks: Map<string, GeminiLockInfo>; presenceDirs: string[] } {
  const locks = new Map<string, GeminiLockInfo>();
  const presenceDirs: string[] = [];
  for (const { variant, root } of antigravityRoots(home)) {
    const dir = join(root, 'presence');
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    presenceDirs.push(dir);
    for (const name of names) {
      const m = LOCK_FILE.exec(name);
      if (!m) continue;
      const id = m[1].toLowerCase();
      try {
        const st = statSync(join(dir, name));
        const born = st.birthtimeMs > 0 ? Math.min(st.birthtimeMs, st.mtimeMs) : st.mtimeMs;
        const prev = locks.get(id);
        if (!prev || born > prev.createdAt) locks.set(id, { sessionId: id, variant, createdAt: born });
      } catch {
        // sumiu entre a listagem e o stat
      }
    }
  }
  return { locks, presenceDirs };
}

/**
 * Mapa hash SHA-256 → caminho do projeto a partir de `<home>/projects.json` (Gemini CLI), quando existir.
 * Lê só os caminhos das chaves de `projects` (nunca credenciais).
 */
export function readGeminiProjectsMap(home: string): Map<string, string> {
  const out = new Map<string, string>();
  const file = join(home, 'projects.json');
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { projects?: Record<string, unknown> };
    const map = raw?.projects && typeof raw.projects === 'object' ? raw.projects : raw;
    if (!map || typeof map !== 'object') return out;
    for (const [k, v] of Object.entries(map)) {
      if (typeof k === 'string' && (k.startsWith('/') || /^[A-Za-z]:[\\/]/.test(k))) {
        const hash = createHash('sha256').update(k).digest('hex');
        out.set(hash, k);
        out.set(hash.toLowerCase(), k);
        if (typeof v === 'string' && v.trim()) out.set(v.trim(), k);
      }
    }
  } catch {
    // ausente ou ilegível
  }
  return out;
}

/** Caminho do projeto de uma pasta `tmp/<projectHash>` do Gemini CLI (`.project_root` ou `projects.json`). */
export function readGeminiProjectRoot(home: string, projectHash: string, projectsMap?: ReadonlyMap<string, string>): string | undefined {
  const marker = join(home, 'tmp', projectHash, '.project_root');
  try {
    const text = readFileSync(marker, 'utf8').trim();
    if (text && (text.startsWith('/') || /^[A-Za-z]:[\\/]/.test(text))) return text;
  } catch {
    // sem .project_root
  }
  return projectsMap?.get(projectHash) ?? projectsMap?.get(projectHash.toLowerCase());
}

/**
 * Índice das sessões de uma pasta do Gemini (Antigravity + Gemini CLI), com cache de caminhos.
 */
export class GeminiIndex {
  private files = new Map<string, GeminiSessionFile>();
  /** UUIDs já vistos sem `transcript.jsonl` (evita re-stat repetido em pastas antigas vazias). */
  private emptyBrain = new Map<string, number>();
  private lastScan = -Infinity;
  private lastFullScan = -Infinity;

  constructor(
    readonly home: string,
    private readonly now: () => number = Date.now,
  ) {}

  find(sessionId: string): GeminiSessionFile | undefined {
    const hit = this.files.get(sessionId) ?? this.files.get(sessionId.toLowerCase());
    if (hit && existsSync(hit.path)) return hit;
    if (this.now() - this.lastScan >= 2_000) this.scanRecent();
    return this.files.get(sessionId) ?? this.files.get(sessionId.toLowerCase());
  }

  hint(sessionId: string, path: string, kind: GeminiSessionFile['kind'], variant: string, projectHash?: string): void {
    try {
      const st = statSync(path);
      if (!st.isFile()) return;
      this.files.set(sessionId, { sessionId, path, kind, variant, projectHash, mtimeMs: st.mtimeMs, size: st.size });
    } catch {
      // ainda não existe
    }
  }

  /**
   * Varredura rápida: descobre pastas novas em `brain/` e atualiza `stat` só de arquivos recentes (últimas 2 h) ou
   * recém-criados. A varredura completa roda no máximo a cada 30 s (evita milhares de `stat` sobre WSL 9P).
   */
  scanRecent(recentWindowMs = 2 * 3600_000): GeminiSessionFile[] {
    const now = this.now();
    if (this.lastFullScan === -Infinity || now - this.lastFullScan >= 30_000) return this.scanAll();
    this.lastScan = now;

    // 1. Atualiza sessões já conhecidas que foram modificadas há pouco
    for (const [id, f] of [...this.files]) {
      if (now - f.mtimeMs > recentWindowMs) continue;
      try {
        const st = statSync(f.path);
        if (st.isFile()) {
          f.mtimeMs = st.mtimeMs;
          f.size = st.size;
        } else this.files.delete(id);
      } catch {
        this.files.delete(id);
      }
    }

    // 2. Procura novas pastas `<uuid>` em `brain/` ainda não indexadas
    for (const { variant, root } of antigravityRoots(this.home)) {
      const brain = join(root, 'brain');
      for (const name of listDir(brain)) {
        if (!UUID_RE.test(name)) continue;
        const id = name.toLowerCase();
        if (this.files.has(id)) continue;
        const missAt = this.emptyBrain.get(id);
        // Re-checa pastas recém-criadas (podem ainda estar gravando o 1º transcript.jsonl); antigas só a cada 30 s.
        if (missAt !== undefined && now - missAt < 3_000) continue;
        const path = join(brain, name, '.system_generated', 'logs', 'transcript.jsonl');
        try {
          const st = statSync(path);
          if (!st.isFile()) continue;
          this.emptyBrain.delete(id);
          this.files.set(id, { sessionId: id, path, kind: 'antigravity', variant, mtimeMs: st.mtimeMs, size: st.size });
        } catch {
          this.emptyBrain.set(id, now);
        }
      }
    }

    // 3. Gemini CLI (`tmp/<hash>/chats`) costuma ter poucos arquivos: verifica novos
    this.scanCliChats(this.files);
    return [...this.files.values()];
  }

  /** Varre todas as pastas de sessões do Antigravity e do Gemini CLI. */
  scanAll(): GeminiSessionFile[] {
    const now = this.now();
    this.lastScan = this.lastFullScan = now;
    const next = new Map<string, GeminiSessionFile>();
    this.emptyBrain.clear();

    // 1. Antigravity: <root>/brain/<uuid>/.system_generated/logs/transcript.jsonl
    for (const { variant, root } of antigravityRoots(this.home)) {
      const brain = join(root, 'brain');
      for (const name of listDir(brain)) {
        if (!UUID_RE.test(name)) continue;
        const id = name.toLowerCase();
        const path = join(brain, name, '.system_generated', 'logs', 'transcript.jsonl');
        try {
          const st = statSync(path);
          if (!st.isFile()) continue;
          const prev = next.get(id);
          if (!prev || st.mtimeMs >= prev.mtimeMs) {
            next.set(id, { sessionId: id, path, kind: 'antigravity', variant, mtimeMs: st.mtimeMs, size: st.size });
          }
        } catch {
          this.emptyBrain.set(id, now);
        }
      }
    }

    // 2. Gemini CLI: <home>/tmp/<projectHash>/chats/session-*.{jsonl,json}
    this.scanCliChats(next);

    this.files = next;
    return [...next.values()];
  }

  private scanCliChats(target: Map<string, GeminiSessionFile>): void {
    const tmp = join(this.home, 'tmp');
    for (const hash of listDir(tmp)) {
      const chats = join(tmp, hash, 'chats');
      for (const name of listDir(chats)) {
        const parsed = parseGeminiChatName(name);
        if (!parsed) continue;
        const path = join(chats, name);
        try {
          const st = statSync(path);
          if (!st.isFile()) continue;
          const kind: GeminiSessionFile['kind'] = parsed.jsonl ? 'gemini-cli-jsonl' : 'gemini-cli-json';
          const sid = readCliSessionId(path, kind) ?? parsed.fileStem;
          if (!isGeminiSessionId(sid)) continue;
          const prev = target.get(sid);
          if (!prev || (prev.kind === 'gemini-cli-json' && kind === 'gemini-cli-jsonl') || st.mtimeMs > prev.mtimeMs) {
            target.set(sid, { sessionId: sid, path, kind, variant: 'gemini-cli', projectHash: hash, mtimeMs: st.mtimeMs, size: st.size });
          }
        } catch {
          // sumiu
        }
      }
    }
  }

  /** Sessões modificadas nos últimos `maxAgeMs`. */
  recentlyModified(maxAgeMs: number): GeminiSessionFile[] {
    const now = this.now();
    return this.scanRecent(Math.max(maxAgeMs, 2 * 3600_000)).filter((f) => now - f.mtimeMs <= maxAgeMs);
  }
}

/** Lê rapidamente o `sessionId` do início de um arquivo do Gemini CLI (primeiros 4 KB). */
function readCliSessionId(path: string, kind: 'gemini-cli-jsonl' | 'gemini-cli-json'): string | undefined {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return undefined;
  }
  try {
    const buf = Buffer.alloc(4096);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const head = buf.subarray(0, n).toString('utf8');
    if (kind === 'gemini-cli-jsonl') {
      const nl = head.indexOf('\n');
      const first = nl >= 0 ? head.slice(0, nl) : head;
      try {
        const obj = JSON.parse(first) as { sessionId?: unknown };
        if (typeof obj?.sessionId === 'string' && isGeminiSessionId(obj.sessionId)) return obj.sessionId;
      } catch {
        // cai na regex abaixo
      }
    }
    const m = /"sessionId"\s*:\s*"([^"]+)"/.exec(head);
    return m && isGeminiSessionId(m[1]) ? m[1] : undefined;
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

// ------------------------------------------------------------------ leitura rápida do começo da sessão

export const HEAD_SCAN_BYTES = 256 * 1024;
export const FULL_TITLE_SCAN_BYTES = 64 * 1024;
export const MAX_JSON_SESSION_BYTES = 16 * 1024 * 1024;

export interface GeminiHead {
  meta?: GeminiMeta;
  title?: string;
  cwd?: string;
  model?: string;
  firstAt?: number;
}

export interface GeminiSessionSummary {
  cwd?: string;
  title?: string;
  /** Título explícito de tarefa delegada pelo T3 (`thread:delegated-task:...`), que prevalece sobre o prompt injetado. */
  taskTitle?: string;
}

/**
 * Lê o primeiro `USER_INPUT` não truncado de `transcript_full.jsonl` (irmão de `transcript.jsonl`, dentro da mesma
 * pasta `brain/<uuid>/.system_generated/logs/`) quando o compacto truncou no meio de `<t3_code_instructions>`.
 */
export function readTitleFromFullTranscript(compactPath: string): string | undefined {
  const fullPath = join(dirname(compactPath), 'transcript_full.jsonl');
  if (!existsSync(fullPath)) return undefined;
  let fd: number;
  try {
    fd = openSync(fullPath, 'r');
  } catch {
    return undefined;
  }
  try {
    const buf = Buffer.alloc(FULL_TITLE_SCAN_BYTES);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const chunk = buf.subarray(0, n).toString('utf8');
    const lines = chunk.split('\n');
    const state = createGeminiState();
    const ctx = { idPrefix: '', now: 0, activities: false };
    for (const line of lines) {
      if (!line.trim()) continue;
      parseGeminiLine(state, line, ctx);
      if (state.title) return state.title;
    }
    // Se a 1ª linha excedeu 64 KB, ainda tenta extrair `<user_request>` direto do trecho lido
    const m = /"type"\s*:\s*"USER_INPUT"[\s\S]*?"content"\s*:\s*"((?:[^"\\]|\\.)*)/i.exec(chunk);
    if (m) {
      try {
        const decoded = JSON.parse(`"${m[1]}"`) as string;
        const cleaned = sanitizeGeminiTitle(cleanPromptForTitle(decoded));
        if (cleaned) return cleaned;
      } catch {
        // segue sem título
      }
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/**
 * Lê o começo de um arquivo de sessão do Antigravity ou Gemini CLI atrás de metadados, título, modelo e projeto.
 */
export function readGeminiHead(
  file: Pick<GeminiSessionFile, 'path' | 'kind'>,
  projectRoots?: ReadonlyMap<string, string>,
): GeminiHead {
  if (file.kind === 'gemini-cli-json') {
    try {
      const st = statSync(file.path);
      if (st.size > MAX_JSON_SESSION_BYTES) return {};
      const raw = readFileSync(file.path, 'utf8');
      const state = createGeminiState();
      parseGeminiJsonSession(state, raw, { idPrefix: '', now: 0, activities: false });
      return {
        meta: state.meta,
        title: state.title,
        cwd: (state.cwd ? normalizeGeminiWorkspace(state.cwd, projectRoots) : undefined) ?? inferWorkspacePath(state.seenPaths, projectRoots),
        model: state.model,
        firstAt: state.firstAt,
      };
    } catch {
      return {};
    }
  }
  let fd: number;
  try {
    fd = openSync(file.path, 'r');
  } catch {
    return {};
  }
  try {
    const buf = Buffer.alloc(HEAD_SCAN_BYTES);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const chunk = buf.subarray(0, n).toString('utf8');
    const lines = chunk.split('\n');
    if (n === HEAD_SCAN_BYTES) lines.pop(); // última linha pode ter sido cortada
    const state = createGeminiState();
    const ctx = { idPrefix: '', now: 0, activities: false };
    let checkedFullTitle = false;
    for (const line of lines) {
      if (!line.trim()) continue;
      parseGeminiLine(state, line, ctx);
      if (!checkedFullTitle && file.kind === 'antigravity' && /"type"\s*:\s*"USER_INPUT"/.test(line)) {
        checkedFullTitle = true;
        if (!state.title) state.title = readTitleFromFullTranscript(file.path);
      }
    }
    let title = state.title;
    if (!title && file.kind === 'antigravity' && !checkedFullTitle) {
      title = readTitleFromFullTranscript(file.path);
    }
    return {
      meta: state.meta,
      title,
      cwd: (state.cwd ? normalizeGeminiWorkspace(state.cwd, projectRoots) : undefined) ?? inferWorkspacePath(state.seenPaths, projectRoots),
      model: state.model,
      firstAt: state.firstAt,
    };
  } catch {
    return {};
  } finally {
    closeSync(fd);
  }
}

interface ReadOnlySqliteDb {
  prepare(sql: string): { all(...args: unknown[]): Array<Record<string, unknown>> };
  close(): void;
}

/**
 * Executa `fn` num banco SQLite em modo somente leitura. Tenta acesso direto (lê `-wal` ao vivo no host) e, se a
 * primeira consulta falhar (ex.: `disk I/O error` ao mapear `-shm` sobre 9P/WSL em `/mnt/c`), repete com `?immutable=1`.
 */
function withReadOnlySqlite<T>(dbPath: string, fn: (db: ReadOnlySqliteDb) => T): T | undefined {
  if (!existsSync(dbPath)) return undefined;
  let DatabaseSync: new (path: string, opts?: { readOnly?: boolean }) => ReadOnlySqliteDb;
  try {
    const req = createRequire(import.meta.url);
    DatabaseSync = (req('node:sqlite') as { DatabaseSync: typeof DatabaseSync }).DatabaseSync;
  } catch {
    return undefined;
  }
  const attempt = (target: string): T => {
    const db = new DatabaseSync(target, { readOnly: true });
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  try {
    return attempt(dbPath);
  } catch {
    try {
      return attempt(`${pathToFileURL(dbPath).href}?immutable=1`);
    } catch {
      return undefined;
    }
  }
}

function isMissingSchemaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table|no such column/i.test(msg);
}

/**
 * Lê SOMENTE `conversation_id`, `workspace_uris` e `title` de `conversation_summaries.db` (somente leitura;
 * nunca lê `conversations_fts` nem conteúdo de mensagens). Útil para sessões locais do Antigravity (como perguntas
 * puras sem leitura de arquivos do projeto) e para resolver worktrees no Docker via host.
 */
export function readAntigravitySessionSummaries(
  dirs: readonly string[],
  projectRoots?: ReadonlyMap<string, string>,
  maxAgeMs = 7 * 86_400_000,
  now = Date.now(),
): Map<string, GeminiSessionSummary> {
  const out = new Map<string, GeminiSessionSummary>();
  const cutoff = now - maxAgeMs;
  for (const dir of dirs) {
    for (const { root } of antigravityRoots(dir)) {
      const dbPath = join(root, 'conversation_summaries.db');
      withReadOnlySqlite(dbPath, (db) => {
        const rows = db
          .prepare('SELECT conversation_id, workspace_uris, title, last_modified_time FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 100')
          .all();
        for (const row of rows) {
          const id = typeof row.conversation_id === 'string' ? row.conversation_id.trim().toLowerCase() : '';
          if (!id || !UUID_RE.test(id)) continue;
          const mod = typeof row.last_modified_time === 'string' ? Date.parse(row.last_modified_time) : NaN;
          if (maxAgeMs > 0 && Number.isFinite(mod) && mod < cutoff) continue;
          let cwd: string | undefined;
          if (typeof row.workspace_uris === 'string' && row.workspace_uris.trim()) {
            try {
              const uris = JSON.parse(row.workspace_uris) as unknown;
              if (Array.isArray(uris)) {
                for (const u of uris) {
                  if (typeof u !== 'string') continue;
                  const norm = normalizeGeminiWorkspace(u, projectRoots);
                  if (norm) {
                    cwd = norm;
                    break;
                  }
                }
              }
            } catch {
              // ignora JSON inválido
            }
          }
          const rawTitle = typeof row.title === 'string' ? row.title.trim() : '';
          const safeTitle = rawTitle && !/^T3 Code Instructions/i.test(rawTitle) ? sanitizeGeminiTitle(rawTitle) : '';
          const title = safeTitle || undefined;
          if (cwd || title) {
            const prev = out.get(id);
            out.set(id, { cwd: cwd ?? prev?.cwd, title: title ?? prev?.title });
          }
        }
      });
    }
  }
  return out;
}

/** Extrai o UUID nativo da sessão Antigravity de `provider_thread_id` ou `provider_turn_id` do T3 Code. */
export function extractAntigravitySessionUuid(rawId: unknown): string | undefined {
  if (typeof rawId !== 'string' || !rawId) return undefined;
  let decoded = rawId;
  try {
    decoded = decodeURIComponent(rawId);
  } catch {
    // mantém bruto
  }
  const m = /(?:native-thread:|native-turn:(?:provider-instance:[^:]+:)?)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:$|:)/i.exec(decoded);
  return m ? m[1].toLowerCase() : undefined;
}

/**
 * Lê SOMENTE `thread_id`, `title`, `workspace_root` e o vínculo nativo Antigravity (`<uuid>`) em
 * `<t3Root>/userdata/statev2.sqlite` (somente leitura; nunca lê mensagens nem payloads). Para subagentes delegados
 * pelo T3 (`thread:delegated-task:...`), preenche `taskTitle` com o título real da tarefa delegada.
 */
export function readT3SessionSummaries(
  t3Root: string,
  projectRoots?: ReadonlyMap<string, string>,
  maxAgeMs = 7 * 86_400_000,
  now = Date.now(),
): Map<string, GeminiSessionSummary> {
  const out = new Map<string, GeminiSessionSummary>();
  const cutoff = now - maxAgeMs;
  withReadOnlySqlite(join(t3Root, 'userdata', 'statev2.sqlite'), (db) => {
    out.clear();
    const collect = (rows: Array<Record<string, unknown>>) => {
      for (const row of rows) {
        const id = extractAntigravitySessionUuid(row.native_ref);
        if (!id) continue;
        const mod = typeof row.ts === 'string' ? Date.parse(row.ts) : NaN;
        if (maxAgeMs > 0 && Number.isFinite(mod) && mod < cutoff) continue;
        const rawRoot = typeof row.workspace_root === 'string' ? row.workspace_root : '';
        const cwd = rawRoot ? normalizeGeminiWorkspace(rawRoot, projectRoots) : undefined;
        const rawTitle = typeof row.title === 'string' ? row.title.trim() : '';
        const safeTitle = rawTitle && !/^T3 Code Instructions/i.test(rawTitle) ? sanitizeGeminiTitle(rawTitle) : '';
        const title = safeTitle || undefined;
        const isDelegated = typeof row.thread_id === 'string' && row.thread_id.startsWith('thread:delegated-task:');
        const taskTitle = isDelegated ? title : undefined;
        if (!cwd && !title && !taskTitle) continue;
        const prev = out.get(id);
        const merged: GeminiSessionSummary = {};
        if (prev?.cwd ?? cwd) merged.cwd = prev?.cwd ?? cwd;
        if (prev?.title ?? title) merged.title = prev?.title ?? title;
        if (prev?.taskTitle ?? taskTitle) merged.taskTitle = prev?.taskTitle ?? taskTitle;
        out.set(id, merged);
      }
    };
    try {
      collect(
        db
          .prepare(
            `SELECT pt.provider_thread_id AS native_ref, t.thread_id, t.title, p.workspace_root, pt.updated_at AS ts
             FROM orchestration_v2_projection_provider_threads pt
             JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
             LEFT JOIN projection_projects p ON p.project_id = t.project_id
             WHERE pt.driver = 'antigravity'
               AND pt.provider_thread_id LIKE '%:native-thread:%'
               AND pt.provider_thread_id NOT LIKE '%:native-thread:pending%'
               AND t.deleted_at IS NULL
             ORDER BY pt.updated_at DESC
             LIMIT 300`,
          )
          .all(),
      );
    } catch (err) {
      if (!isMissingSchemaError(err)) throw err;
    }
    try {
      collect(
        db
          .prepare(
            `SELECT trn.provider_turn_id AS native_ref, t.thread_id, t.title, p.workspace_root, trn.started_at AS ts
             FROM orchestration_v2_projection_provider_turns trn
             JOIN orchestration_v2_projection_threads t ON t.thread_id = trn.thread_id
             LEFT JOIN projection_projects p ON p.project_id = t.project_id
             WHERE trn.provider_turn_id LIKE 'provider-turn:provider:antigravity:native-turn:%'
               AND t.deleted_at IS NULL
             ORDER BY trn.started_at DESC
             LIMIT 200`,
          )
          .all(),
      );
    } catch (err) {
      if (!isMissingSchemaError(err)) throw err;
    }
  });
  return out;
}

/** Combina metadados de `conversation_summaries.db` (Antigravity) com títulos/projetos de threads do T3 (`statev2.sqlite`). */
export function mergeGeminiSessionSummaries(
  dirs: readonly string[],
  t3Root: string | undefined,
  projectRoots?: ReadonlyMap<string, string>,
  maxAgeMs = 7 * 86_400_000,
  now = Date.now(),
): Map<string, GeminiSessionSummary> {
  const out = readAntigravitySessionSummaries(dirs, projectRoots, maxAgeMs, now);
  if (!t3Root) return out;
  for (const [id, t3] of readT3SessionSummaries(t3Root, projectRoots, maxAgeMs, now)) {
    const prev = out.get(id);
    const merged: GeminiSessionSummary = {};
    if (t3.cwd ?? prev?.cwd) merged.cwd = t3.cwd ?? prev?.cwd;
    if (t3.title ?? prev?.title) merged.title = t3.title ?? prev?.title;
    if (t3.taskTitle ?? prev?.taskTitle) merged.taskTitle = t3.taskTitle ?? prev?.taskTitle;
    out.set(id, merged);
  }
  return out;
}

/** Desserializa HABBLAUD_GEMINI_SESSIONS (`{ [sessionId]: { cwd?, title?, taskTitle? } }`) passado pelo host no Docker. */
export function parseGeminiSessionsEnv(
  raw: string | undefined,
  projectRoots?: ReadonlyMap<string, string>,
): Map<string, GeminiSessionSummary> {
  const out = new Map<string, GeminiSessionSummary>();
  if (!raw?.trim()) return out;
  try {
    const obj = JSON.parse(raw) as unknown;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
    for (const [id, val] of Object.entries(obj as Record<string, unknown>)) {
      if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
      const r = val as Record<string, unknown>;
      const rawCwd = typeof r.cwd === 'string' ? r.cwd : undefined;
      const cwd = rawCwd ? (normalizeGeminiWorkspace(rawCwd, projectRoots) ?? rawCwd) : undefined;
      const title = typeof r.title === 'string' ? sanitizeGeminiTitle(r.title) || undefined : undefined;
      const taskTitle = typeof r.taskTitle === 'string' ? sanitizeGeminiTitle(r.taskTitle) || undefined : undefined;
      if (cwd || title || taskTitle) {
        const entry: GeminiSessionSummary = {};
        if (cwd) entry.cwd = cwd;
        if (title) entry.title = title;
        if (taskTitle) entry.taskTitle = taskTitle;
        out.set(id.toLowerCase(), entry);
      }
    }
  } catch {
    // inválido
  }
  return out;
}
