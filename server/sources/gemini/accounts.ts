// Contas do Gemini (Gemini CLI e Google Antigravity): uma pasta por conta (~/.gemini, ~/.gemini-trabalho... e
// contas isoladas do Antigravity no T3 Code em ~/.t3/userdata/providers/antigravity/<sha256>). Node puro e sem
// dependências externas: também é importado por scripts/docker-up.ts (via tsx) no host.
//
// Descoberta:
// - Fonte de verdade das contas do T3: `<t3Root>/userdata/settings.json`, chave `providerInstances` (somente entradas
//   com `driver === "antigravity"` e `enabled === true`, lendo apenas `driver`, `enabled` e `displayName`). Nunca usa
//   `caches/antigravity_*.json` nem lê a pasta `secrets/` ou outras chaves do `settings.json`.
// - Contas T3 sem nenhuma sessão modificada nas últimas 24 h (T3_RECENT_WINDOW_MS) ficam de fora para não ocupar
//   espaço no escritório.
// - HABBLAUD_GEMINI_DIRS (lista separada por vírgula) substitui a detecção padrão de ~/.gemini*; quando alguma pasta
//   listada é um ~/.gemini (ex.: /mnt/c/Users/ExampleUser/.gemini no WSL), também procura contas T3 irmãs em
//   `<pai>/.t3/userdata/providers/antigravity/*` (desligue com HABBLAUD_T3_ANTIGRAVITY=0).
// - Sem HABBLAUD_GEMINI_DIRS: GEMINI_CLI_HOME, `$HOME/.gemini*` com cara de Gemini (isGeminiHome) e contas T3 em
//   `$HOME/.t3` (ou HABBLAUD_T3_DIR).
//
// Privacidade: NUNCA lê `oauth_creds.json`, `google_accounts.json`, `acp_token.json`, `antigravity-oauth-token`,
// `config.json`, `secrets/` nem `caches/antigravity_*.json`.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ACCOUNT_COLORS,
  accountIds,
  expandHome,
  isCodexHome,
  parseAccountOverrides,
  readShellAliases,
  shortcutsByDir,
  type AccountOverride,
  type DetectedAccount,
} from '../../accounts/detect';

/** Subpastas de produtos Antigravity dentro de ~/.gemini ou de uma conta T3. */
export const ANTIGRAVITY_DIRS = ['antigravity', 'antigravity-acp', 'antigravity-cli', 'antigravity-ide'] as const;

/** Cor padrão do Gemini (verde da paleta do Habblaud, nunca laranja). */
export const GEMINI_COLOR = '#5cc97b';

/** Janela padrão de recência (24 h) para contas T3 aparecerem no escritório. */
export const T3_RECENT_WINDOW_MS = 24 * 3600_000;

const SHA256_DIR = /^[0-9a-f]{64}$/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCK_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.lock$/i;
const CLI_CHAT_RE = /^session-[^/\\]+\.(?:jsonl|json)$/i;

export interface T3AntigravityInstance {
  id: string;
  displayName: string;
  hash: string;
  dir: string;
}

export interface DiscoverGeminiOptions {
  /** Janela de recência para contas T3 (padrão 24 h; 0 = sem filtro de recência). */
  maxAgeMs?: number;
  now?: number;
}

function splitList(v: string | undefined): string[] {
  return (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function t3AntigravityDisabled(env: NodeJS.ProcessEnv): boolean {
  const v = env.HABBLAUD_T3_ANTIGRAVITY?.trim();
  return !!v && !/^(1|true|yes|sim|on)$/i.test(v);
}

/** Rótulo amigável de fallback quando `displayName` não está preenchido (`antigravity_example-account-a` -> `example-account-a`). */
function t3FriendlyName(instanceId: string): string {
  const stripped = instanceId.replace(/^antigravity_/i, '').trim();
  return stripped || instanceId;
}

/** A pasta está dentro de `<base>/.t3/userdata/providers/antigravity/<hash>`? */
export function isT3AntigravityDir(p: string): boolean {
  const norm = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return /\/\.t3\/userdata\/providers\/antigravity\/[0-9a-f]{64}$/i.test(norm);
}

/**
 * Lê SOMENTE `providerInstances` (`driver`, `enabled`, `displayName`) de `<t3Root>/userdata/settings.json`.
 * Devolve apenas instâncias com `driver === "antigravity"` e `enabled === true`.
 * Nunca lê outras chaves do `settings.json`, nem `secrets/`, nem `caches/`.
 */
export function readT3ProviderInstances(t3Root: string): T3AntigravityInstance[] {
  const settingsPath = join(t3Root, 'userdata', 'settings.json');
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(settingsPath, 'utf8'));
  } catch {
    return [];
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const instances = (raw as Record<string, unknown>).providerInstances;
  if (!instances || typeof instances !== 'object' || Array.isArray(instances)) return [];

  const base = join(t3Root, 'userdata', 'providers', 'antigravity');
  const out: T3AntigravityInstance[] = [];
  for (const [id, entry] of Object.entries(instances as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    if (rec.driver !== 'antigravity' || rec.enabled !== true) continue;
    const displayName = str(rec.displayName) ?? t3FriendlyName(id);
    const hash = createHash('sha256').update(id).digest('hex');
    out.push({ id, displayName, hash, dir: join(base, hash) });
  }
  out.sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id));
  return out;
}

/** Metadados da conta T3 (de `settings.json` -> `providerInstances`) para uma pasta `<t3Root>/userdata/providers/antigravity/<hash>`. */
export function t3InstanceForDir(dir: string): T3AntigravityInstance | undefined {
  const hash = basename(dir).toLowerCase();
  if (!SHA256_DIR.test(hash)) return undefined;
  const providersAntigravity = dirname(dir);
  if (basename(providersAntigravity).toLowerCase() !== 'antigravity') return undefined;
  const providers = dirname(providersAntigravity);
  if (basename(providers).toLowerCase() !== 'providers') return undefined;
  const userdata = dirname(providers);
  if (basename(userdata).toLowerCase() !== 'userdata') return undefined;
  const t3Root = dirname(userdata);
  return readT3ProviderInstances(t3Root).find((inst) => inst.hash === hash);
}

/** Nome (id) da conta T3 para uma pasta `<t3Root>/userdata/providers/antigravity/<hash>`. */
export function t3InstanceIdForDir(dir: string): string | undefined {
  return t3InstanceForDir(dir)?.id;
}

/** Confere se uma pasta do Gemini/Antigravity tem ao menos uma sessão modificada dentro de `maxAgeMs`. */
export function hasRecentGeminiSession(dir: string, maxAgeMs: number = T3_RECENT_WINDOW_MS, now: number = Date.now()): boolean {
  if (maxAgeMs <= 0) return true;
  const cutoff = now - maxAgeMs;
  const roots: string[] = [];
  for (const sub of ANTIGRAVITY_DIRS) {
    const r = join(dir, sub);
    if (isDir(join(r, 'brain')) || isDir(join(r, 'presence'))) roots.push(r);
  }
  if (isDir(join(dir, 'brain')) || isDir(join(dir, 'presence'))) roots.push(dir);

  for (const root of roots) {
    const brain = join(root, 'brain');
    try {
      for (const name of readdirSync(brain)) {
        if (!UUID_RE.test(name)) continue;
        try {
          const st = statSync(join(brain, name, '.system_generated', 'logs', 'transcript.jsonl'));
          if (st.isFile() && st.mtimeMs >= cutoff) return true;
        } catch {
          // sem transcript ainda
        }
      }
    } catch {
      // sem brain
    }
    const presence = join(root, 'presence');
    try {
      for (const name of readdirSync(presence)) {
        if (!LOCK_RE.test(name)) continue;
        try {
          const st = statSync(join(presence, name));
          if (st.mtimeMs >= cutoff) return true;
        } catch {
          // sumiu
        }
      }
    } catch {
      // sem presence
    }
  }

  const tmp = join(dir, 'tmp');
  try {
    for (const hash of readdirSync(tmp)) {
      const chats = join(tmp, hash, 'chats');
      try {
        for (const name of readdirSync(chats)) {
          if (!CLI_CHAT_RE.test(name)) continue;
          try {
            const st = statSync(join(chats, name));
            if (st.isFile() && st.mtimeMs >= cutoff) return true;
          } catch {
            // sumiu
          }
        }
      } catch {
        // sem chats
      }
    }
  } catch {
    // sem tmp
  }
  return false;
}

/**
 * Descobre pastas de contas Antigravity ativas do T3 Code a partir de `<t3Root>/userdata/settings.json`
 * (`providerInstances` com `driver: "antigravity"` e `enabled: true`). Exclui contas sem sessão nas últimas 24 h.
 */
export function discoverT3AntigravityDirs(t3Root: string, opts: DiscoverGeminiOptions = {}): string[] {
  const maxAgeMs = opts.maxAgeMs ?? T3_RECENT_WINDOW_MS;
  const now = opts.now ?? Date.now();
  const instances = readT3ProviderInstances(t3Root);
  const dirs: string[] = [];
  for (const inst of instances) {
    if (!isGeminiHome(inst.dir)) continue;
    if (maxAgeMs > 0 && !hasRecentGeminiSession(inst.dir, maxAgeMs, now)) continue;
    dirs.push(inst.dir);
  }
  return dirs;
}

/**
 * Lê SOMENTE `title` e `workspace_root` da tabela `projection_projects` em `<t3Root>/userdata/statev2.sqlite`
 * (somente leitura, `immutable=1`, sem locks). Devolve mapa `chave_normalizada -> workspace_root` para associar
 * worktrees do T3 ao projeto real.
 */
export function readT3Projects(t3Root: string): Map<string, string> {
  const out = new Map<string, string>();
  const dbPath = join(t3Root, 'userdata', 'statev2.sqlite');
  if (!isFile(dbPath)) return out;
  try {
    const req = createRequire(import.meta.url);
    const sqlite = req('node:sqlite') as { DatabaseSync: new (path: string, opts?: { readOnly?: boolean }) => { prepare(sql: string): { all(): Array<{ title?: unknown; workspace_root?: unknown }> }; close(): void } };
    const queryRows = (target: string) => {
      const db = new sqlite.DatabaseSync(target, { readOnly: true });
      try {
        return db.prepare('SELECT title, workspace_root FROM projection_projects WHERE deleted_at IS NULL').all();
      } finally {
        db.close();
      }
    };
    let rows: Array<{ title?: unknown; workspace_root?: unknown }>;
    try {
      rows = queryRows(dbPath);
    } catch {
      rows = queryRows(`${pathToFileURL(dbPath).href}?immutable=1`);
    }
    for (const r of rows) {
      const root = str(r.workspace_root);
      if (!root) continue;
      const title = str(r.title);
      if (title) out.set(title.toLowerCase(), root);
      const base = basename(root.replace(/\\/g, '/')).toLowerCase();
      if (base) out.set(base, root);
    }
  } catch {
    // SQLite indisponível, corrompido ou sem tabela: segue sem mapa
  }
  return out;
}

/** Desserializa HABBLAUD_T3_PROJECTS (mapa JSON `nome -> workspaceRoot` vindo do host no Docker). */
export function parseT3ProjectsEnv(raw: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!raw?.trim()) return out;
  try {
    const obj = JSON.parse(raw) as unknown;
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const root = str(v);
      if (k.trim() && root) out.set(k.trim().toLowerCase(), root);
    }
  } catch {
    // inválido
  }
  return out;
}

/**
 * Descobre a raiz `.t3` associada às pastas observadas (HABBLAUD_T3_DIR, irmã de uma pasta `.gemini*` ou `$HOME/.t3`).
 */
export function findT3Root(dirs: readonly string[], env: NodeJS.ProcessEnv = process.env, home: string = env.HOME || homedir()): string | undefined {
  const explicit = env.HABBLAUD_T3_DIR?.trim();
  if (explicit) {
    const p = expandHome(explicit, home);
    if (isDir(p)) return p;
  }
  for (const d of dirs) {
    if (isT3AntigravityDir(d)) {
      const root = dirname(dirname(dirname(dirname(d))));
      if (isDir(root)) return root;
    }
    if (basename(d).startsWith('.gemini')) {
      const sibling = join(dirname(d), '.t3');
      if (isDir(sibling)) return sibling;
    }
  }
  const def = join(home, '.t3');
  return isDir(def) ? def : undefined;
}

/**
 * A pasta é do Gemini CLI ou do Google Antigravity? Confere SOMENTE existência de subpastas/arquivos estruturais
 * (nunca abre credenciais, tokens, oauth_creds.json nem settings.json):
 * - Antigravity: `antigravity/brain`, `antigravity-acp/brain`, `antigravity-cli/brain`, `antigravity-ide/brain`,
 *   subpastas `presence` ou `brain/` direto;
 * - Gemini CLI: `tmp/` com alguma subpasta contendo `chats/` (ou `tmp/` junto de `settings.json`), ou `projects.json`.
 * Pastas com `projects/` (Claude Code) ou cara de Codex ficam de fora.
 */
export function isGeminiHome(p: string): boolean {
  if (!isDir(p)) return false;
  if (isDir(join(p, 'projects')) || isCodexHome(p)) return false;
  if (isDir(join(p, 'brain'))) return true;
  for (const sub of ANTIGRAVITY_DIRS) {
    if (isDir(join(p, sub, 'brain')) || isDir(join(p, sub, 'presence'))) return true;
  }
  if (isFile(join(p, 'projects.json'))) return true;
  const tmp = join(p, 'tmp');
  if (isDir(tmp)) {
    if (isFile(join(p, 'settings.json'))) return true;
    try {
      for (const ent of readdirSync(tmp, { withFileTypes: true })) {
        if ((ent.isDirectory() || ent.isSymbolicLink()) && isDir(join(tmp, ent.name, 'chats'))) return true;
      }
    } catch {
      // ilegível
    }
  }
  return false;
}

/** Pasta padrão do Gemini: GEMINI_CLI_HOME ou $HOME/.gemini. */
export function defaultGeminiHome(env: NodeJS.ProcessEnv, home: string): string {
  const raw = env.GEMINI_CLI_HOME?.trim();
  return raw ? expandHome(raw, home) : join(home, '.gemini');
}

/**
 * Pastas do Gemini observadas. HABBLAUD_GEMINI_DIRS (lista separada por vírgula) substitui a detecção de ~/.gemini*
 * (quando lista uma pasta `.gemini`, também descobre contas T3 irmãs em `<pai>/.t3/userdata/settings.json`,
 * útil no WSL/Docker onde `$HOME` é Linux e a pasta do usuário está em `/mnt/c/Users/...`).
 * Sem HABBLAUD_GEMINI_DIRS: GEMINI_CLI_HOME, `$HOME/.gemini*` e contas T3 em `$HOME/.t3` (ou `HABBLAUD_T3_DIR`).
 */
export function discoverGeminiDirs(
  env: NodeJS.ProcessEnv = process.env,
  home: string = env.HOME || homedir(),
  opts: DiscoverGeminiOptions = {},
): string[] {
  const includeT3 = !t3AntigravityDisabled(env);
  const explicitT3 = env.HABBLAUD_T3_DIR?.trim() ? expandHome(env.HABBLAUD_T3_DIR, home) : undefined;

  const override = splitList(env.HABBLAUD_GEMINI_DIRS);
  if (override.length) {
    const baseDirs = [...new Set(override.map((p) => expandHome(p, home)))].filter(isDir);
    if (!includeT3) return baseDirs;
    const extra: string[] = [];
    if (explicitT3) extra.push(...discoverT3AntigravityDirs(explicitT3, opts));
    for (const d of baseDirs) {
      if (basename(d).startsWith('.gemini')) {
        extra.push(...discoverT3AntigravityDirs(join(dirname(d), '.t3'), opts));
      }
    }
    return [...new Set([...baseDirs, ...extra.map((p) => expandHome(p, home))])];
  }

  const found: string[] = [];
  const main = defaultGeminiHome(env, home);
  if (isGeminiHome(main)) found.push(main);
  try {
    for (const ent of readdirSync(home, { withFileTypes: true })) {
      if (!ent.name.startsWith('.gemini')) continue;
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      const p = join(home, ent.name);
      if (isGeminiHome(p)) found.push(p);
    }
  } catch {
    // $HOME ilegível (ex.: container sem home)
  }
  const baseDirs = [...new Set(found.map((p) => expandHome(p, home)))];
  baseDirs.sort((a, b) => (a === main ? 0 : 1) - (b === main ? 0 : 1) || a.localeCompare(b));

  if (!includeT3) return baseDirs;
  const t3Dirs = discoverT3AntigravityDirs(explicitT3 ?? join(home, '.t3'), opts).map((p) => expandHome(p, home));
  return [...new Set([...baseDirs, ...t3Dirs])];
}

/** Overrides das contas do Gemini em HABBLAUD_ACCOUNTS (vindos do host, no Docker). */
export function geminiOverrides(raw: string | undefined): AccountOverride[] {
  return parseAccountOverrides(raw).filter((o) => o.provider === 'gemini');
}

function matchOverride(overrides: AccountOverride[], id: string, dir: string, home: string): AccountOverride | undefined {
  const norm = (p: unknown) => (typeof p === 'string' && p.trim() ? expandHome(p, home) : undefined);
  return overrides.find((o) => norm(o.mountDir) === dir) ?? overrides.find((o) => norm(o.configDir) === dir) ?? overrides.find((o) => o.id === id);
}

/** Candidatos curtos para pastas locais (`~/.gemini`, `~/.gemini-work`) sem colidir com outras contas. */
function localLetterCandidates(dir: string): string[] {
  const out: string[] = [];
  const suffix = /^\.?gemini[-_.]+([A-Za-z])/i.exec(basename(dir))?.[1]?.toUpperCase();
  if (suffix) out.push(suffix);
  out.push('G', 'M', 'N', 'J', 'K', 'Q');
  for (let i = 0; i < 26; i++) out.push(String.fromCharCode(65 + i));
  return out;
}

/** Ids estáveis: usa `instanceId` (ex.: `antigravity_example-account-a`) para contas T3, senão `basename`, desambiguados. */
function geminiAccountIds(dirs: string[], t3Insts: (T3AntigravityInstance | undefined)[]): string[] {
  const baseIds = accountIds(dirs);
  const seen = new Map<string, number>();
  return dirs.map((_, i) => {
    const base = t3Insts[i]?.id ?? baseIds[i];
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}~${n}`;
  });
}

export interface GeminiDetectOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  /** Letras e cores já usadas pelas contas do Claude Code e do Codex. */
  taken?: { shorts?: Iterable<string>; colors?: Iterable<string> };
}

/**
 * Uma conta por pasta do Gemini (incluindo contas T3 Antigravity), NA MESMA ORDEM de `dirs`.
 * Contas T3 ganham selo verde `G` (GEMINI_COLOR) e nome `Gemini · <displayName>`.
 * `configDir` é o caminho para exibição (no Docker, o do host, vindo de HABBLAUD_ACCOUNTS).
 */
export function detectGeminiAccounts(dirs: string[], opts: GeminiDetectOptions = {}): DetectedAccount[] {
  const env = opts.env ?? process.env;
  const home = opts.home ?? (env.HOME || homedir());
  const overrides = geminiOverrides(env.HABBLAUD_ACCOUNTS);
  const shortcuts = shortcutsByDir(readShellAliases(home, 'gemini'), home, defaultGeminiHome(env, home));
  const t3Insts = dirs.map((d) => t3InstanceForDir(d));
  const ids = geminiAccountIds(dirs, t3Insts);
  const usedShorts = new Set([...(opts.taken?.shorts ?? [])].map((s) => s.toUpperCase()));
  const usedColors = new Set(opts.taken?.colors ?? []);

  const partial = dirs.map((dir, i) => {
    const ov = matchOverride(overrides, ids[i], resolve(dir), home);
    const t3 = t3Insts[i];
    const rawShort = str(ov?.short)?.slice(0, 3) ?? (t3 ? 'G' : shortcuts.get(resolve(dir)));
    const short = t3 ? rawShort : rawShort && !usedShorts.has(rawShort.toUpperCase()) ? rawShort : undefined;
    return { dir, id: str(ov?.id) ?? ids[i], ov, t3, short };
  });
  for (const p of partial) if (!p.t3 && p.short) usedShorts.add(p.short.toUpperCase());
  const localCount = partial.filter((p) => !p.t3).length;

  return partial.map((p) => {
    let short: string;
    if (p.t3) {
      short = p.short ?? 'G';
    } else {
      short = p.short ?? localLetterCandidates(p.dir).find((l) => !usedShorts.has(l.toUpperCase())) ?? '?';
      usedShorts.add(short.toUpperCase());
    }
    let color = str(p.ov?.color);
    if (!color) {
      // Gemini (local e T3) usa sempre o verde do Gemini (#5cc97b), nunca laranja.
      color = p.t3 || !usedColors.has(GEMINI_COLOR) ? GEMINI_COLOR : (ACCOUNT_COLORS.find((c) => !usedColors.has(c)) ?? GEMINI_COLOR);
      if (!p.t3) usedColors.add(color);
    }
    const defaultName = p.t3 ? `Gemini · ${p.t3.displayName}` : localCount > 1 ? `Gemini ${short}` : 'Gemini';
    const acc: DetectedAccount = {
      id: p.id,
      provider: 'gemini',
      configDir: str(p.ov?.configDir) ?? p.dir,
      short,
      name: str(p.ov?.name) ?? defaultName,
      color,
    };
    const plan = str(p.ov?.plan);
    if (plan) acc.plan = plan;
    return acc;
  });
}
