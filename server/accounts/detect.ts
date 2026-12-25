// Detecção das contas do Claude Code (um config dir por conta) e dos seus metadados.
// Node puro e sem dependências: também é importado por scripts/docker-up.ts (via tsx) no host.
// Uma pasta do Codex (CODEX_HOME, ex.: ~/.codex) também tem `sessions/` e fica de fora (isCodexHome): as contas
// do Codex são descobertas pela fonte do Codex e entram no AccountsService com `provider: 'codex'`.
//
// Privacidade: do .claude.json lemos SOMENTE o e-mail e a organização do perfil da conta
// (oauthAccount.{emailAddress, organizationName}) e o cache de uso (cachedUsageUtilization);
// dos arquivos de shell, SOMENTE as linhas `alias X='... claude ...'` (e `alias X='... codex ...'`, para as
// contas do Codex: ver sources/codex/accounts.ts). Credenciais nunca são lidas e nada disso vai para o log.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { Provider } from '../../shared/types';
import { tr } from '../../shared/i18n';
import { isWsl, WSL_MOUNTS } from '../wsl';

export interface DetectedAccount {
  id: string;
  /** Ferramenta da conta; ausente = 'claude' (detectAccounts só devolve contas do Claude Code). */
  provider?: Provider;
  configDir: string;
  short: string;
  name: string;
  email?: string;
  organization?: string;
  plan?: string;
  color: string;
  cachedUsage?: unknown;
}

/** Paleta fixa e bem distinta, atribuída na ordem estável das contas. */
export const ACCOUNT_COLORS = ['#f08a3c', '#4aa8e8', '#5cc97b', '#a77bf3', '#f06fa0'] as const;

const RC_FILES = ['.zshrc', '.bashrc', '.zprofile', '.bash_profile'];

/** Override vindo de HABBLAUD_ACCOUNTS (o host passa os metadados prontos para o container). */
export interface AccountOverride {
  id?: string;
  /** Ferramenta da conta; ausente = 'claude'. As do Codex ficam fora da descoberta das contas do Claude Code. */
  provider?: Provider;
  configDir?: string;
  mountDir?: string;
  short?: string;
  name?: string;
  email?: string;
  organization?: string;
  plan?: string;
  color?: string;
  cachedUsage?: unknown;
}

export interface ClaudeAlias {
  /** Nome do alias, como digitado no shell (ex.: "d"). */
  name: string;
  /**
   * Pasta absoluta da variável do alias (CLAUDE_CONFIG_DIR; no Codex, CODEX_HOME); ausente = conta padrão
   * ($HOME/.claude; no Codex, a pasta padrão dele).
   */
  configDir?: string;
}

function splitList(v: string | undefined): string[] {
  return (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Expande `~`, `$HOME` e `${HOME}` e devolve o caminho absoluto sem barra final. */
export function expandHome(p: string, home: string): string {
  const expanded = p
    .trim()
    .replace(/^~(?=[\\/]|$)/, home)
    .replace(/\$\{HOME\}|\$HOME\b/g, home);
  const abs = resolve(expanded);
  return abs.length > 1 ? abs.replace(/\/+$/, '') : abs;
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Nomes das subpastas (e links) de uma pasta; ilegível ou inexistente = nenhuma. */
function listDirs(p: string): string[] {
  try {
    return readdirSync(p, { withFileTypes: true })
      .filter((e) => e.isDirectory() || e.isSymbolicLink())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Pasta de ano (AAAA) dentro de sessions/: o Codex guarda os rollouts em sessions/AAAA/MM/DD/. */
const YEAR_DIR = /^\d{4}$/;

/**
 * A pasta é do Codex (um CODEX_HOME, ex.: ~/.codex)? Ela também tem `sessions/`; sem esta checagem viraria uma
 * conta do Claude Code vazia e o watcher leria `sessions/` como o registro de sessões. Só marcas que o Claude Code
 * nunca grava, conferidas pela EXISTÊNCIA (nada é aberto, nem `auth.json` nem `config.toml`):
 * - `sessions/AAAA/` (rollouts por data; o Claude Code guarda `sessions/<pid>.json` direto ali);
 * - `thread-writer-locks/` ou `archived_sessions/`;
 * - `config.toml` ou `auth.json`.
 * Com `projects/` (que o Codex não cria) é sempre do Claude Code: nenhuma conta que já funcionava deixa de valer.
 * Pasta inexistente ou vazia não é do Codex.
 */
export function isCodexHome(p: string): boolean {
  if (isDir(join(p, 'projects'))) return false;
  if (isDir(join(p, 'thread-writer-locks')) || isDir(join(p, 'archived_sessions'))) return true;
  if (isFile(join(p, 'config.toml')) || isFile(join(p, 'auth.json'))) return true;
  try {
    return readdirSync(join(p, 'sessions'), { withFileTypes: true }).some((e) => e.isDirectory() && YEAR_DIR.test(e.name));
  } catch {
    return false;
  }
}

/** Tem a cara de um config dir do Claude Code (`projects/` ou `sessions/`), sem olhar se é do Codex. */
function hasClaudeLayout(p: string): boolean {
  return isDir(join(p, 'projects')) || isDir(join(p, 'sessions'));
}

/** Config dir do Claude Code: `projects/` ou `sessions/`, e não é uma pasta do Codex. */
export function isClaudeDir(p: string): boolean {
  return hasClaudeLayout(p) && !isCodexHome(p);
}

export function isDefaultDir(dir: string, home: string): boolean {
  return resolve(dir) === resolve(home, '.claude');
}

export function parseAccountOverrides(raw: string | undefined): AccountOverride[] {
  if (!raw?.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((o): o is AccountOverride => !!o && typeof o === 'object' && !Array.isArray(o));
  } catch {
    return [];
  }
}

/** Overrides das contas do Claude Code (sem `provider` ou com 'claude'); os do Codex ficam com a fonte dele. */
function claudeOverrides(raw: string | undefined): AccountOverride[] {
  return parseAccountOverrides(raw).filter((o) => o.provider === undefined || o.provider === 'claude');
}

/**
 * Config dirs observados. HABBLAUD_CLAUDE_DIRS (lista separada por vírgula) substitui tudo;
 * senão: diretórios `$HOME/.claude*` com `projects/` ou `sessions/`, mais CLAUDE_CONFIG_DIR
 * (também aceita lista) e os `mountDir` de HABBLAUD_ACCOUNTS que existirem.
 * Em todos os caminhos, pastas do Codex ficam de fora (isCodexHome; ver codexDirsRefused).
 * Ordem estável: a conta padrão primeiro, depois alfabética.
 */
export function discoverClaudeDirs(env: NodeJS.ProcessEnv = process.env, home: string = env.HOME || homedir()): string[] {
  return scanClaudeDirs(env, home).dirs;
}

/**
 * Pastas que a descoberta das contas do Claude Code encontrou (ou recebeu de HABBLAUD_CLAUDE_DIRS,
 * CLAUDE_CONFIG_DIR ou HABBLAUD_ACCOUNTS) e recusou por serem do Codex: para avisar quem as listou.
 */
export function codexDirsRefused(env: NodeJS.ProcessEnv = process.env, home: string = env.HOME || homedir()): string[] {
  return scanClaudeDirs(env, home).codex;
}

/**
 * Config dirs do Claude Code do WINDOWS vistos do WSL: `<mounts>/<unidade>/Users/<perfil>/.claude*` com `projects/`
 * ou `sessions/`. Fora do WSL, nenhum. Só para OBSERVAR: os instaladores (hooks, mod, statusline) usam
 * discoverClaudeDirs e nunca gravam no Claude Code do Windows.
 */
export function discoverWindowsClaudeDirs(env: NodeJS.ProcessEnv = process.env, mounts: string = WSL_MOUNTS): string[] {
  if (!isWsl(env)) return [];
  const found: string[] = [];
  for (const drive of listDirs(mounts).filter((name) => /^[a-z]$/.test(name))) {
    const users = join(mounts, drive, 'Users');
    for (const profile of listDirs(users)) {
      for (const name of listDirs(join(users, profile))) {
        const p = join(users, profile, name);
        if (name.startsWith('.claude') && isClaudeDir(p)) found.push(p);
      }
    }
  }
  return found.sort((a, b) => a.localeCompare(b));
}

/**
 * Config dirs que o SERVIDOR observa: os de discoverClaudeDirs e, no WSL, os do Claude Code do Windows
 * (discoverWindowsClaudeDirs). HABBLAUD_CLAUDE_DIRS continua substituindo tudo.
 */
export function discoverObservedClaudeDirs(
  env: NodeJS.ProcessEnv = process.env,
  home: string = env.HOME || homedir(),
  mounts: string = WSL_MOUNTS,
): string[] {
  const dirs = discoverClaudeDirs(env, home);
  if (splitList(env.HABBLAUD_CLAUDE_DIRS).length) return dirs;
  return [...new Set([...dirs, ...discoverWindowsClaudeDirs(env, mounts)])];
}

function scanClaudeDirs(env: NodeJS.ProcessEnv, home: string): { dirs: string[]; codex: string[] } {
  const codex: string[] = [];
  /** Fora se for do Codex (anotado em `codex`). */
  const notCodex = (p: string) => {
    if (!isCodexHome(p)) return true;
    codex.push(p);
    return false;
  };
  const unique = (list: string[]) => [...new Set(list)];

  const override = splitList(env.HABBLAUD_CLAUDE_DIRS);
  if (override.length) {
    const dirs = unique(override.map((p) => expandHome(p, home)));
    return { dirs: dirs.filter(notCodex), codex };
  }

  const found: string[] = [];
  try {
    for (const ent of readdirSync(home, { withFileTypes: true })) {
      if (!ent.name.startsWith('.claude')) continue;
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      const p = join(home, ent.name);
      if (hasClaudeLayout(p) && notCodex(p)) found.push(p);
    }
  } catch {
    // $HOME ilegível (ex.: container sem home): segue com as outras fontes
  }
  for (const p of splitList(env.CLAUDE_CONFIG_DIR)) {
    const abs = expandHome(p, home);
    if (isDir(abs) && notCodex(abs)) found.push(abs);
  }
  for (const o of claudeOverrides(env.HABBLAUD_ACCOUNTS)) {
    if (typeof o.mountDir !== 'string') continue;
    if (hasClaudeLayout(o.mountDir) && notCodex(o.mountDir)) found.push(expandHome(o.mountDir, home));
  }
  const dirs = unique(found.map((p) => expandHome(p, home)));
  dirs.sort((a, b) => {
    const da = isDefaultDir(a, home) ? 0 : 1;
    const db = isDefaultDir(b, home) ? 0 : 1;
    return da - db || a.localeCompare(b);
  });
  return { dirs, codex: unique(codex.map((p) => expandHome(p, home))) };
}

const ALIAS_RE = /^\s*alias\s+([A-Za-z0-9_][A-Za-z0-9_.-]*)=(?:'([^']*)'|"((?:[^"\\]|\\.)*)")\s*(?:#.*)?$/;
/** O que identifica o alias de cada ferramenta: o comando invocado e a variável com a pasta da conta. */
const ALIAS_TOOLS: Record<'claude' | 'codex' | 'gemini' | 'grok', { invokes: RegExp; dir: RegExp }> = {
  claude: {
    invokes: /(?:^|[\s;&|(])(?:[\w.~/-]*\/)?claude(?=$|[\s;&|)])/,
    dir: /\bCLAUDE_CONFIG_DIR=(?:"([^"]*)"|'([^']*)'|([^\s;&|]+))/,
  },
  codex: {
    invokes: /(?:^|[\s;&|(])(?:[\w.~/-]*\/)?codex(?=$|[\s;&|)])/,
    dir: /\bCODEX_HOME=(?:"([^"]*)"|'([^']*)'|([^\s;&|]+))/,
  },
  gemini: {
    invokes: /(?:^|[\s;&|(])(?:[\w.~/-]*\/)?(?:gemini|agy)(?=$|[\s;&|)])/,
    dir: /\bGEMINI_CLI_HOME=(?:"([^"]*)"|'([^']*)'|([^\s;&|]+))/,
  },
  grok: {
    invokes: /(?:^|[\s;&|(])(?:[\w.~:\\/-]*[/\\])?grok(?:\.exe)?(?=$|[\s;&|)])/,
    dir: /\bGROK_HOME=(?:"([^"]*)"|'([^']*)'|([^\s;&|]+))/,
  },
};

/**
 * Extrai os aliases de shell que invocam a ferramenta (`claude`, `codex` ou `grok`), com a pasta da conta
 * (CLAUDE_CONFIG_DIR, CODEX_HOME ou GROK_HOME). Considera SOMENTE linhas `alias NOME='...'` (ou com aspas duplas);
 * qualquer outra linha é ignorada.
 */
export function parseToolAliases(text: string, home: string, tool: 'claude' | 'codex' | 'gemini' | 'grok'): ClaudeAlias[] {
  const { invokes, dir: dirRe } = ALIAS_TOOLS[tool];
  const out: ClaudeAlias[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = ALIAS_RE.exec(line);
    if (!m) continue;
    const body = m[2] ?? m[3]?.replace(/\\(.)/g, '$1') ?? '';
    if (!invokes.test(body)) continue;
    const dir = dirRe.exec(body);
    const raw = dir ? (dir[1] ?? dir[2] ?? dir[3]) : undefined;
    const abs = raw ? expandHome(raw, home) : undefined;
    // GEMINI_CLI_HOME troca a pasta pessoal, e não a da conta, que fica em `.gemini` dentro dela.
    out.push(abs ? { name: m[1], configDir: tool === 'gemini' ? join(abs, '.gemini') : abs } : { name: m[1] });
  }
  return out;
}

/** Aliases de shell que invocam o `claude` (ver parseToolAliases). */
export function parseClaudeAliases(text: string, home: string): ClaudeAlias[] {
  return parseToolAliases(text, home, 'claude');
}

/** Lê os aliases da ferramenta (padrão: o `claude`) dos arquivos de inicialização do shell do usuário. */
export function readShellAliases(home: string, tool: 'claude' | 'codex' | 'gemini' | 'grok' = 'claude'): ClaudeAlias[] {
  const out: ClaudeAlias[] = [];
  for (const f of RC_FILES) {
    try {
      out.push(...parseToolAliases(readFileSync(join(home, f), 'utf8'), home, tool));
    } catch {
      // arquivo inexistente/ilegível
    }
  }
  return out;
}

/**
 * Escolhe o atalho de cada conta: o alias mais curto (até 3 caracteres); empate = o primeiro declarado. Alias sem
 * pasta é da conta padrão (`defaultDir`; padrão $HOME/.claude).
 */
export function shortcutsByDir(aliases: ClaudeAlias[], home: string, defaultDir: string = resolve(home, '.claude')): Map<string, string> {
  const best = new Map<string, string>();
  for (const a of aliases) {
    if (a.name.length > 3) continue;
    const dir = a.configDir ?? defaultDir;
    const cur = best.get(dir);
    if (cur === undefined || a.name.length < cur.length) best.set(dir, a.name);
  }
  return new Map([...best].map(([dir, name]) => [dir, name.toUpperCase()]));
}

interface GlobalConfigInfo {
  email?: string;
  organization?: string;
  cachedUsage?: unknown;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/**
 * Nome de organização que vale exibir. Contas pessoais recebem um nome gerado automaticamente
 * ("<e-mail>'s Organization"), que não diz nada e ainda aparece em inglês: fica de fora.
 */
export function meaningfulOrganization(organization: string | undefined, email: string | undefined): string | undefined {
  if (!organization) return undefined;
  const generic = /^(.+?)['’]s organi[sz]ation$/i.exec(organization.trim());
  if (generic && (!email || generic[1].trim().toLowerCase() === email.trim().toLowerCase() || generic[1].includes('@'))) return undefined;
  return organization;
}

/**
 * Lê do config global do Claude Code ($HOME/.claude.json para a conta padrão, <dir>/.claude.json
 * para as demais) apenas a identificação da conta e o cache de uso. A conta padrão de OUTRO perfil (a pasta
 * `.claude` do Claude Code do Windows, vista do WSL) também guarda o dela ao lado da pasta.
 */
export function readGlobalConfig(dir: string, home: string): GlobalConfigInfo {
  const candidates = basename(dir) === '.claude' ? [join(dirname(dir), '.claude.json'), join(dir, '.claude.json')] : [join(dir, '.claude.json')];
  let fallback: GlobalConfigInfo | undefined;
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      const j = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      const profile = j.oauthAccount && typeof j.oauthAccount === 'object' ? (j.oauthAccount as Record<string, unknown>) : undefined;
      const cache = j.cachedUsageUtilization && typeof j.cachedUsageUtilization === 'object' ? j.cachedUsageUtilization : undefined;
      const email = str(profile?.emailAddress);
      const info: GlobalConfigInfo = {
        email,
        organization: meaningfulOrganization(str(profile?.organizationName), email),
        cachedUsage: cache,
      };
      if (profile) return info;
      fallback ??= info;
    } catch {
      // JSON inválido (sendo gravado?): tenta o próximo candidato
    }
  }
  return fallback ?? {};
}

function matchOverride(overrides: AccountOverride[], id: string, dir: string, home: string): AccountOverride | undefined {
  const norm = (p: unknown) => (typeof p === 'string' && p.trim() ? expandHome(p, home) : undefined);
  return (
    overrides.find((o) => o.id === id) ??
    overrides.find((o) => norm(o.mountDir) === dir) ??
    overrides.find((o) => norm(o.configDir) === dir)
  );
}

/** Ids das contas (basename do dir), desambiguados se dois dirs tiverem o mesmo nome. */
export function accountIds(dirs: string[]): string[] {
  const seen = new Map<string, number>();
  return dirs.map((d) => {
    const base = basename(d) || d;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}~${n}`;
  });
}

/**
 * Uma conta por config dir, NA MESMA ORDEM de `dirs`.
 * `configDir` é o caminho para exibição (no Docker, o do host, vindo de HABBLAUD_ACCOUNTS).
 */
export function detectAccounts(dirs: string[], opts: { home?: string; env?: NodeJS.ProcessEnv } = {}): DetectedAccount[] {
  const env = opts.env ?? process.env;
  const home = opts.home ?? (env.HOME || homedir());
  const overrides = claudeOverrides(env.HABBLAUD_ACCOUNTS);
  const shortcuts = shortcutsByDir(readShellAliases(home), home);
  const ids = accountIds(dirs);

  const partial = dirs.map((dir, i) => {
    const id = ids[i];
    const ov = matchOverride(overrides, id, resolve(dir), home);
    const cfg = readGlobalConfig(dir, home);
    return { dir, id, ov, cfg, short: str(ov?.short)?.slice(0, 3) ?? shortcuts.get(resolve(dir)) };
  });

  // Contas sem atalho detectado recebem A, B, C... (sem colidir com os atalhos já usados).
  const used = new Set(partial.map((p) => p.short).filter((s): s is string => !!s));
  let next = 0;
  const fallbackShort = () => {
    for (; next < 26; next++) {
      const letter = String.fromCharCode(65 + next);
      if (!used.has(letter)) {
        used.add(letter);
        return letter;
      }
    }
    return '?';
  };

  return partial.map((p, i) => {
    const short = p.short ?? fallbackShort();
    const acc: DetectedAccount = {
      id: p.id,
      configDir: str(p.ov?.configDir) ?? p.dir,
      short,
      // Uma conta só leva o nome da ferramenta (como a do Codex); com várias, o atalho as distingue.
      name: str(p.ov?.name) ?? (dirs.length > 1 ? tr('Conta {0}', [short]) : 'Claude Code'),
      color: str(p.ov?.color) ?? ACCOUNT_COLORS[i % ACCOUNT_COLORS.length],
    };
    const email = str(p.ov?.email) ?? p.cfg.email;
    const organization = meaningfulOrganization(str(p.ov?.organization) ?? p.cfg.organization, email);
    const plan = str(p.ov?.plan);
    const cachedUsage = p.ov?.cachedUsage ?? p.cfg.cachedUsage;
    if (email) acc.email = email;
    if (organization) acc.organization = organization;
    if (plan) acc.plan = plan;
    if (cachedUsage !== undefined) acc.cachedUsage = cachedUsage;
    return acc;
  });
}
