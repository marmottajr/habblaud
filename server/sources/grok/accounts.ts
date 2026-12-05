// Contas do Grok Build (CLI `grok`): uma pasta GROK_HOME por conta (~/.grok, ~/.grok-trabalho...).
//
// Descoberta: HABBLAUD_GROK_DIRS (lista separada por vírgula) substitui tudo; senão GROK_HOME e `$HOME/.grok*`
// que tenham cara de pasta do grok (isGrokHome). Letra: o alias `alias g='GROK_HOME=... grok'` (sem GROK_HOME = a
// pasta padrão); sem alias, uma letra que não colide com as contas já registradas. Cor: da paleta, sem repetir.
// Nome: "Grok" (ou "Grok X" com mais de uma conta).
//
// Privacidade: NUNCA abre `config.toml` nem arquivo de auth (só confere se existem, em isGrokHome). Dos arquivos
// de shell, só as linhas `alias X='... grok ...'`.
import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import {
  ACCOUNT_COLORS,
  accountIds,
  expandHome,
  parseAccountOverrides,
  readShellAliases,
  shortcutsByDir,
  type AccountOverride,
  type DetectedAccount,
} from '../../accounts/detect';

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

/** Pasta padrão: GROK_HOME ou $HOME/.grok. */
export function defaultGrokHome(env: NodeJS.ProcessEnv, home: string): string {
  const raw = env.GROK_HOME?.trim();
  return raw ? expandHome(raw, home) : join(home, '.grok');
}

/**
 * A pasta é do Grok Build? Marcas conferidas só pela existência (nada é aberto): `sessions/`, `active_sessions.json`,
 * `hooks/` ou `config.toml`. Pasta inexistente não conta.
 */
export function isGrokHome(p: string): boolean {
  return isDir(join(p, 'sessions')) || isFile(join(p, 'active_sessions.json')) || isDir(join(p, 'hooks')) || isFile(join(p, 'config.toml'));
}

/**
 * Pastas observadas. HABBLAUD_GROK_DIRS substitui a detecção e vale como veio (só precisa existir). Senão: GROK_HOME
 * e `$HOME/.grok*` que passem em isGrokHome. A padrão primeiro, depois alfabética.
 */
export function discoverGrokDirs(env: NodeJS.ProcessEnv = process.env, home: string = env.HOME || homedir()): string[] {
  const override = splitList(env.HABBLAUD_GROK_DIRS);
  if (override.length) return [...new Set(override.map((p) => expandHome(p, home)))].filter(isDir);
  const found: string[] = [];
  const main = defaultGrokHome(env, home);
  if (isGrokHome(main)) found.push(main);
  try {
    for (const ent of readdirSync(home, { withFileTypes: true })) {
      if (!ent.name.startsWith('.grok')) continue;
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      const p = join(home, ent.name);
      if (isGrokHome(p)) found.push(p);
    }
  } catch {
    // $HOME ilegível
  }
  const dirs = [...new Set(found.map((p) => expandHome(p, home)))];
  dirs.sort((a, b) => (a === main ? 0 : 1) - (b === main ? 0 : 1) || a.localeCompare(b));
  return dirs;
}

function grokOverrides(raw: string | undefined): AccountOverride[] {
  return parseAccountOverrides(raw).filter((o) => o.provider === 'grok');
}

function matchOverride(overrides: AccountOverride[], id: string, dir: string, home: string): AccountOverride | undefined {
  const norm = (p: unknown) => (typeof p === 'string' && p.trim() ? expandHome(p, home) : undefined);
  return overrides.find((o) => norm(o.mountDir) === dir) ?? overrides.find((o) => norm(o.configDir) === dir) ?? overrides.find((o) => o.id === id);
}

/** ".grok-trabalho" → T; a pasta padrão fica com G. */
function letterCandidates(dir: string): string[] {
  const suffix = /^\.?grok[-_.]+([A-Za-z])/i.exec(basename(dir))?.[1]?.toUpperCase();
  const out = suffix ? [suffix] : [];
  out.push('G', 'K', 'Q', 'J');
  for (let i = 0; i < 26; i++) out.push(String.fromCharCode(65 + i));
  return out;
}

export interface GrokDetectOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  /** Letras e cores já usadas por outras contas. */
  taken?: { shorts?: Iterable<string>; colors?: Iterable<string> };
}

/** Uma conta por pasta, na mesma ordem de `dirs`. Sem e-mail (não sai sem ler credencial) e sem plano. */
export function detectGrokAccounts(dirs: string[], opts: GrokDetectOptions = {}): DetectedAccount[] {
  const env = opts.env ?? process.env;
  const home = opts.home ?? (env.HOME || homedir());
  const overrides = grokOverrides(env.HABBLAUD_ACCOUNTS);
  const shortcuts = shortcutsByDir(readShellAliases(home, 'grok'), home, defaultGrokHome(env, home));
  const ids = accountIds(dirs);
  const usedShorts = new Set([...(opts.taken?.shorts ?? [])].map((s) => s.toUpperCase()));
  const usedColors = new Set(opts.taken?.colors ?? []);

  const partial = dirs.map((dir, i) => {
    const ov = matchOverride(overrides, ids[i], resolve(dir), home);
    const short = str(ov?.short)?.slice(0, 3) ?? shortcuts.get(resolve(dir));
    return { dir, id: str(ov?.id) ?? ids[i], ov, short: short && !usedShorts.has(short.toUpperCase()) ? short : undefined };
  });
  for (const p of partial) if (p.short) usedShorts.add(p.short.toUpperCase());

  return partial.map((p) => {
    const short = p.short ?? letterCandidates(p.dir).find((l) => !usedShorts.has(l)) ?? '?';
    usedShorts.add(short.toUpperCase());
    let color = str(p.ov?.color);
    if (!color) {
      color = ACCOUNT_COLORS.find((c) => !usedColors.has(c)) ?? ACCOUNT_COLORS[usedColors.size % ACCOUNT_COLORS.length];
      usedColors.add(color);
    }
    return {
      id: p.id,
      provider: 'grok' as const,
      configDir: str(p.ov?.configDir) ?? p.dir,
      short,
      name: str(p.ov?.name) ?? (dirs.length > 1 ? `Grok ${short}` : 'Grok'),
      color,
    };
  });
}
