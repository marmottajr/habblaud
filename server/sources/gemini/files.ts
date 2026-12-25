// Read-only index of Gemini CLI session files and project metadata.
import { createHash } from 'node:crypto';
import { closeSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { MAX_JSON_SESSION_BYTES } from './json-tail';
import { createGeminiState, isGeminiSessionId, parseGeminiJsonSession, parseGeminiLine, type GeminiMeta, type GeminiState } from './session';

export interface GeminiSessionFile {
  sessionId: string;
  path: string;
  kind: 'gemini-cli-jsonl' | 'gemini-cli-json';
  variant: 'gemini-cli';
  projectHash: string;
  mtimeMs: number;
  size: number;
}

function listDir(dir: string): string[] {
  try { return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() || e.isFile()).map((e) => e.name); }
  catch { return []; }
}

export function parseGeminiChatName(name: string): { fileStem: string; jsonl: boolean } | undefined {
  const m = /^(session-[^/\\]+)\.(jsonl|json)$/i.exec(name);
  return m ? { fileStem: m[1], jsonl: m[2].toLowerCase() === 'jsonl' } : undefined;
}

export function readGeminiProjectsMap(home: string): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const raw = JSON.parse(readFileSync(join(home, 'projects.json'), 'utf8')) as Record<string, unknown>;
    const projects = raw.projects && typeof raw.projects === 'object' ? raw.projects as Record<string, unknown> : raw;
    for (const [root, hash] of Object.entries(projects)) {
      if (!root.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(root)) continue;
      out.set(createHash('sha256').update(root).digest('hex'), root);
      if (typeof hash === 'string') out.set(hash, root);
    }
  } catch { /* absent */ }
  return out;
}

export function readGeminiProjectRoot(home: string, hash: string, projects?: ReadonlyMap<string, string>): string | undefined {
  try {
    const root = readFileSync(join(home, 'tmp', hash, '.project_root'), 'utf8').trim();
    if (root.startsWith('/') || /^[A-Za-z]:[\\/]/.test(root)) return root;
  } catch { /* absent */ }
  return projects?.get(hash);
}

function readSessionId(path: string, kind: GeminiSessionFile['kind']): string | undefined {
  let fd: number;
  try { fd = openSync(path, 'r'); } catch { return undefined; }
  try {
    const buf = Buffer.alloc(4096);
    const head = buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString('utf8');
    const first = kind === 'gemini-cli-jsonl' ? head.split('\n', 1)[0] : head;
    const id = /"sessionId"\s*:\s*"([^"]+)"/.exec(first)?.[1];
    return isGeminiSessionId(id) ? id : undefined;
  } catch { return undefined; }
  finally { closeSync(fd); }
}

interface CachedSessionId {
  ino: number;
  birthtimeMs: number;
  minSize: number;
  sessionId: string;
}

export class GeminiIndex {
  private files = new Map<string, GeminiSessionFile>();
  private readonly idCache = new Map<string, CachedSessionId>();
  private lastFullScan = -Infinity;
  constructor(readonly home: string, private readonly now: () => number = Date.now) {}

  private scan(minMtimeMs?: number): GeminiSessionFile[] {
    const found = new Map<string, GeminiSessionFile>();
    let rootReal: string;
    try {
      rootReal = realpathSync(this.home);
    } catch {
      if (minMtimeMs === undefined) {
        this.files = found;
        this.lastFullScan = this.now();
      }
      return [];
    }
    for (const hash of listDir(join(this.home, 'tmp'))) {
      for (const name of listDir(join(this.home, 'tmp', hash, 'chats'))) {
        const parsed = parseGeminiChatName(name);
        if (!parsed) continue;
        const path = join(this.home, 'tmp', hash, 'chats', name);
        try {
          // Olha mtime e tamanho pelo stat ANTES de resolver realpath ou abrir o arquivo para ler o sessionId.
          const st = statSync(path);
          if (!st.isFile()) continue;
          if (minMtimeMs !== undefined && st.mtimeMs < minMtimeMs) continue;
          if (!parsed.jsonl && st.size > MAX_JSON_SESSION_BYTES) continue;
          const real = realpathSync(path);
          if (!real.startsWith(rootReal + sep)) continue;
          const kind = parsed.jsonl ? 'gemini-cli-jsonl' : 'gemini-cli-json';
          const cached = this.idCache.get(real);
          let sessionId: string;
          if (cached && cached.ino === st.ino && cached.birthtimeMs === st.birthtimeMs && st.size >= cached.minSize) {
            sessionId = cached.sessionId;
          } else {
            const idInFile = readSessionId(real, kind);
            sessionId = idInFile ?? parsed.fileStem;
            // Só o id lido do arquivo vai para o cache: o nome do arquivo é provisório até o id aparecer no começo dele.
            if (idInFile && st.size > 0) this.idCache.set(real, { ino: st.ino, birthtimeMs: st.birthtimeMs, minSize: Math.min(st.size, 4096), sessionId: idInFile });
          }
          if (!isGeminiSessionId(sessionId)) continue;
          const entry: GeminiSessionFile = { sessionId, path, kind, variant: 'gemini-cli', projectHash: hash, mtimeMs: st.mtimeMs, size: st.size };
          const prev = found.get(sessionId);
          if (!prev || (prev.kind === 'gemini-cli-json' && kind === 'gemini-cli-jsonl') || st.mtimeMs > prev.mtimeMs) {
            found.set(sessionId, entry);
          }
        } catch { /* disappeared */ }
      }
    }
    if (minMtimeMs === undefined) {
      this.files = found;
      this.lastFullScan = this.now();
    } else {
      for (const [id, f] of found) this.files.set(id, f);
    }
    return [...found.values()];
  }

  scanAll(): GeminiSessionFile[] {
    return this.scan();
  }
  scanRecent(maxAgeMs = 2 * 3600_000): GeminiSessionFile[] {
    return this.scan(this.now() - maxAgeMs);
  }
  find(id: string): GeminiSessionFile | undefined {
    const known = this.files.get(id);
    if (known) return known;
    if (this.now() - this.lastFullScan > 2_000) this.scanAll();
    return this.files.get(id);
  }
  recentlyModified(maxAgeMs: number): GeminiSessionFile[] {
    return this.scan(this.now() - maxAgeMs);
  }
}

export const HEAD_SCAN_BYTES = 256 * 1024;
export interface GeminiHead {
  meta?: GeminiMeta;
  title?: string;
  /** Só o `cwd` gravado na sessão. Sem ele, quem lê decide com `seenPaths` (ver geminiProjectDir). */
  cwd?: string;
  seenPaths: string[];
  model?: string;
  firstAt?: number;
}

function headFrom(state: GeminiState): GeminiHead {
  return { meta: state.meta, title: state.title, cwd: state.cwd, seenPaths: state.seenPaths, model: state.model, firstAt: state.firstAt };
}

export function readGeminiHead(file: GeminiSessionFile): GeminiHead {
  if (file.kind === 'gemini-cli-json') {
    try {
      const st = statSync(file.path);
      if (st.size > MAX_JSON_SESSION_BYTES) return { seenPaths: [] };
      const raw = readFileSync(file.path, 'utf8');
      const state = createGeminiState();
      parseGeminiJsonSession(state, raw, { idPrefix: '', now: 0, activities: false });
      return headFrom(state);
    } catch { return { seenPaths: [] }; }
  }
  let fd: number;
  try { fd = openSync(file.path, 'r'); } catch { return { seenPaths: [] }; }
  try {
    const buf = Buffer.allocUnsafe(HEAD_SCAN_BYTES);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const lines = buf.subarray(0, n).toString('utf8').split('\n');
    if (n === HEAD_SCAN_BYTES && lines.length > 1) lines.pop();
    const state = createGeminiState();
    for (const line of lines) if (line.trim()) parseGeminiLine(state, line, { idPrefix: '', now: 0, activities: false });
    return headFrom(state);
  } catch { return { seenPaths: [] }; }
  finally { closeSync(fd); }
}
