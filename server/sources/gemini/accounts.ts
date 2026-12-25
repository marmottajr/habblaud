// Gemini CLI account discovery. Only session folders and project metadata are inspected.
import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import {
  ACCOUNT_COLORS, accountIds, expandHome, isCodexHome, parseAccountOverrides,
  readShellAliases, shortcutsByDir, type DetectedAccount,
} from '../../accounts/detect';

export const GEMINI_COLOR = '#5cc97b';

function isDir(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

export function isGeminiHome(dir: string): boolean {
  if (!isDir(dir) || isDir(join(dir, 'projects')) || isCodexHome(dir)) return false;
  const tmp = join(dir, 'tmp');
  if (!isDir(tmp)) return false;
  try {
    return readdirSync(tmp, { withFileTypes: true }).some(
      (entry) => entry.isDirectory() && isDir(join(tmp, entry.name, 'chats')),
    );
  } catch { return false; }
}

/** `.gemini` dentro da pasta pessoal, que o Gemini CLI troca pela de GEMINI_CLI_HOME quando a variável existe. */
export function defaultGeminiHome(env: NodeJS.ProcessEnv, home: string): string {
  const cliHome = env.GEMINI_CLI_HOME?.trim();
  return join(cliHome ? expandHome(cliHome, home) : home, '.gemini');
}

export function discoverGeminiDirs(env: NodeJS.ProcessEnv = process.env, home = env.HOME || homedir()): string[] {
  const explicit = env.HABBLAUD_GEMINI_DIRS?.split(',').map((x) => x.trim()).filter(Boolean);
  if (explicit?.length) return [...new Set(explicit.map((p) => expandHome(p, home)))].filter(isDir);
  const main = defaultGeminiHome(env, home);
  const dirs = isGeminiHome(main) ? [main] : [];
  try {
    for (const entry of readdirSync(home, { withFileTypes: true })) {
      if (!entry.name.startsWith('.gemini') || !entry.isDirectory()) continue;
      const dir = join(home, entry.name);
      // `~/.gemini-trabalho/.gemini`: a pasta de quem usa GEMINI_CLI_HOME=~/.gemini-trabalho.
      dirs.push(...[dir, join(dir, '.gemini')].filter(isGeminiHome));
    }
  } catch { /* inaccessible home */ }
  return [...new Set(dirs)].sort((a, b) => (a === main ? -1 : b === main ? 1 : a.localeCompare(b)));
}

/** Letra tirada do nome da pasta; na `.gemini` de um GEMINI_CLI_HOME, do nome da pasta que a contém. */
function letterOf(dir: string): string {
  const name = basename(dir) === '.gemini' ? basename(dirname(dir)) : basename(dir);
  return name.replace(/^\.gemini[-_.]?/i, '').replace(/^\.+/, '').charAt(0).toUpperCase();
}

export interface GeminiDetectOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  taken?: { shorts?: Iterable<string>; colors?: Iterable<string> };
}

export function detectGeminiAccounts(dirs: string[], opts: GeminiDetectOptions = {}): DetectedAccount[] {
  const env = opts.env ?? process.env;
  const home = opts.home ?? env.HOME ?? homedir();
  const overrides = parseAccountOverrides(env.HABBLAUD_ACCOUNTS).filter((o) => o.provider === 'gemini');
  const aliases = shortcutsByDir(readShellAliases(home, 'gemini'), home, defaultGeminiHome(env, home));
  const ids = accountIds(dirs);
  // O "G" é da conta da pasta pessoal; sem ela, da primeira.
  const own = join(home, '.gemini');
  const main = dirs.includes(own) ? own : dirs[0];
  const usedShorts = new Set([...(opts.taken?.shorts ?? [])].map((s) => s.toUpperCase()));
  const usedColors = new Set(opts.taken?.colors ?? []);
  return dirs.map((dir, i) => {
    const override = overrides.find((o) => o.mountDir === dir || o.configDir === dir || o.id === ids[i]);
    const preferred = override?.short || aliases.get(resolve(dir)) || (dir === main ? 'G' : letterOf(dir));
    const short = preferred && !usedShorts.has(preferred.toUpperCase()) ? preferred : 'G';
    usedShorts.add(short.toUpperCase());
    const color = override?.color || (!usedColors.has(GEMINI_COLOR) ? GEMINI_COLOR : ACCOUNT_COLORS.find((c) => !usedColors.has(c)) ?? GEMINI_COLOR);
    usedColors.add(color);
    return {
      id: override?.id || ids[i], provider: 'gemini', configDir: override?.configDir || dir,
      short, name: override?.name || (dirs.length > 1 ? `Gemini ${short}` : 'Gemini'),
      color, ...(override?.plan ? { plan: override.plan } : {}),
    };
  });
}
