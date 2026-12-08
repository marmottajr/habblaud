// Read-only index of Gemini CLI session files and project metadata.
import { createHash } from 'node:crypto';
import { closeSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { createGeminiState, inferWorkspacePath, isGeminiSessionId, normalizeGeminiWorkspace, parseGeminiJsonSession, parseGeminiLine, type GeminiMeta } from './session';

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

export class GeminiIndex {
  private files = new Map<string, GeminiSessionFile>();
  private lastScan = -Infinity;
  constructor(readonly home: string, private readonly now: () => number = Date.now) {}
  scanAll(): GeminiSessionFile[] {
    const next = new Map<string, GeminiSessionFile>();
    let rootReal: string;
    try { rootReal = realpathSync(this.home); } catch { this.files = next; this.lastScan = this.now(); return []; }
    for (const hash of listDir(join(this.home, 'tmp'))) {
      for (const name of listDir(join(this.home, 'tmp', hash, 'chats'))) {
        const parsed = parseGeminiChatName(name);
        if (!parsed) continue;
        const path = join(this.home, 'tmp', hash, 'chats', name);
        try {
          const real = realpathSync(path);
          if (!real.startsWith(rootReal + sep)) continue;
          const st = statSync(real);
          if (!st.isFile()) continue;
          const kind = parsed.jsonl ? 'gemini-cli-jsonl' : 'gemini-cli-json';
          const sessionId = readSessionId(real, kind) ?? parsed.fileStem;
          if (!isGeminiSessionId(sessionId)) continue;
          const prev = next.get(sessionId);
          if (!prev || (prev.kind === 'gemini-cli-json' && kind === 'gemini-cli-jsonl') || st.mtimeMs > prev.mtimeMs)
            next.set(sessionId, { sessionId, path, kind, variant: 'gemini-cli', projectHash: hash, mtimeMs: st.mtimeMs, size: st.size });
        } catch { /* disappeared */ }
      }
    }
    this.files = next;
    this.lastScan = this.now();
    return [...next.values()];
  }
  scanRecent(): GeminiSessionFile[] { return this.scanAll(); }
  find(id: string): GeminiSessionFile | undefined {
    if (this.now() - this.lastScan > 2_000) this.scanAll();
    return this.files.get(id);
  }
  recentlyModified(maxAgeMs: number): GeminiSessionFile[] {
    return this.scanAll().filter((f) => this.now() - f.mtimeMs <= maxAgeMs);
  }
}

export const MAX_JSON_SESSION_BYTES = 16 * 1024 * 1024;
export interface GeminiHead { meta?: GeminiMeta; title?: string; cwd?: string; model?: string; firstAt?: number }
export function readGeminiHead(file: GeminiSessionFile): GeminiHead {
  try {
    const st = statSync(file.path);
    if (file.kind === 'gemini-cli-json' && st.size > MAX_JSON_SESSION_BYTES) return {};
    const raw = readFileSync(file.path, 'utf8').slice(0, file.kind === 'gemini-cli-json' ? MAX_JSON_SESSION_BYTES : 256 * 1024);
    const state = createGeminiState();
    if (file.kind === 'gemini-cli-json') parseGeminiJsonSession(state, raw, { idPrefix: '', now: 0, activities: false });
    else for (const line of raw.split('\n')) parseGeminiLine(state, line, { idPrefix: '', now: 0, activities: false });
    return { meta: state.meta, title: state.title, cwd: (state.cwd ? normalizeGeminiWorkspace(state.cwd) : undefined) ?? inferWorkspacePath(state.seenPaths), model: state.model, firstAt: state.firstAt };
  } catch { return {}; }
}
