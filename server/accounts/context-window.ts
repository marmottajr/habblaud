// Janela de contexto de cada sessão do Claude Code, como o próprio Claude Code informa ao comando de statusline
// (`context_window.context_window_size`). O scripts/statusline-tap.mjs grava <usageDir>/context/<sessionId>.json com
// SÓ {sessionId, contextWindow, fetchedAt}. Sem esse arquivo a janela fica desconhecida e o escritório mostra só os
// tokens, sem porcentagem: o modelo do transcript não basta (o mesmo modelo pode rodar com janelas diferentes).
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Subpasta de <usageDir> com um arquivo por sessão. */
export const CONTEXT_SUBDIR = 'context';
/** Arquivos maiores que isto não são do tap (ele grava ~100 bytes): ignorados. */
const MAX_FILE_BYTES = 4 * 1024;
/** Janelas fora disto não são plausíveis: ignoradas. */
const MIN_WINDOW = 1_000;
const MAX_WINDOW = 100_000_000;
/** Cada arquivo é conferido (stat) no máximo a cada tanto. */
const RECHECK_MS = 5_000;

/** Id de sessão que pode virar nome de arquivo (o Claude Code usa UUIDs). */
export function safeSessionId(id: unknown): string | undefined {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : undefined;
}

/** Janela plausível (inteiro positivo), ou undefined. */
export function plausibleWindow(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_WINDOW && n <= MAX_WINDOW ? n : undefined;
}

/** Interpreta o conteúdo de um arquivo do tap; só vale se for da sessão pedida. */
export function parseContextFile(raw: string, sessionId: string): number | undefined {
  try {
    const j = JSON.parse(raw) as unknown;
    if (!j || typeof j !== 'object' || Array.isArray(j)) return undefined;
    const r = j as Record<string, unknown>;
    return r.sessionId === sessionId ? plausibleWindow(r.contextWindow) : undefined;
  } catch {
    return undefined;
  }
}

export interface ContextWindowLookup {
  /** Janela da sessão, se o tap a gravou; undefined = desconhecida. */
  get(sessionId: string): number | undefined;
}

/** Lê <dir>/context/<sessionId>.json com cache por arquivo (só relê o que mudou de tamanho ou data). */
export class ContextWindowReader implements ContextWindowLookup {
  private cache = new Map<string, { checkedAt: number; size: number; mtimeMs: number; window?: number }>();

  constructor(
    readonly usageDir: string,
    private readonly now: () => number = Date.now,
  ) {}

  get(sessionId: string): number | undefined {
    const id = safeSessionId(sessionId);
    if (!id) return undefined;
    const now = this.now();
    const cached = this.cache.get(id);
    if (cached && now - cached.checkedAt >= 0 && now - cached.checkedAt < RECHECK_MS) return cached.window;
    const path = join(this.usageDir, CONTEXT_SUBDIR, `${id}.json`);
    let size: number;
    let mtimeMs: number;
    try {
      const st = statSync(path);
      if (!st.isFile()) throw new Error('not a file');
      size = st.size;
      mtimeMs = st.mtimeMs;
    } catch {
      this.remember(id, { checkedAt: now, size: -1, mtimeMs: 0 });
      return undefined;
    }
    if (cached && cached.size === size && cached.mtimeMs === mtimeMs) {
      cached.checkedAt = now;
      return cached.window;
    }
    let window: number | undefined;
    if (size <= MAX_FILE_BYTES) {
      try {
        window = parseContextFile(readFileSync(path, 'utf8'), id);
      } catch {
        window = undefined; // sumiu entre o stat e a leitura
      }
    }
    this.remember(id, { checkedAt: now, size, mtimeMs, window });
    return window;
  }

  private remember(id: string, entry: { checkedAt: number; size: number; mtimeMs: number; window?: number }): void {
    this.cache.delete(id);
    this.cache.set(id, entry);
    if (this.cache.size > 256) this.cache.delete(this.cache.keys().next().value as string);
  }
}
