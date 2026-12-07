// Instala (ou remove) os hooks do Habblaud no Gemini CLI (~/.gemini/settings.json) e no Google Antigravity
// (~/.gemini/config/hooks.json). Roda no HOST, com tsx:
//
//   npm run gemini:install     # acrescenta os hooks do Habblaud (faz backup antes; outros hooks ficam)
//   npm run gemini:uninstall   # tira só os hooks do Habblaud (os outros ficam intactos)
//   npm run gemini:status      # mostra, por pasta, se os hooks estão lá e se o Habblaud está respondendo
//   (opções: --dry-run, --conta <id>, --port <n>, --node <caminho>)
//
// Pastas: HABBLAUD_GEMINI_DIRS (lista separada por vírgula; substitui tudo) ou GEMINI_CLI_HOME e ~/.gemini*.
// Nunca toca em pastas do Claude Code nem do Codex.
//
// - No Gemini CLI (<pasta>/settings.json): acrescenta no FIM de cada evento em `hooks.<Evento>` um grupo com o
//   handler {name: "habblaud", type: "command", command: 'node "<Habblaud>/mod/habblaud-gemini/hook.mjs"', timeout: 5000}.
// - No Google Antigravity (<pasta>/config/hooks.json, quando existir config/ ou antigravity/): grava a chave nomeada
//   `"habblaud"` apenas com eventos de observação (SessionStart, PreInvocation, PostToolUse, PostInvocation, Stop),
//   sem mexer em PreToolUse nem em chaves de outros hooks.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isClaudeDir, isCodexHome } from '../server/accounts/detect';
import { ANTIGRAVITY_DIRS, discoverGeminiDirs, isT3AntigravityDir } from '../server/sources/gemini/accounts';
import { chooseNode, MIN_NODE_MAJOR, nodeMajor, quoteHookPath } from './codex-install';
import { readSettings, tildify, writeSettings, type Settings } from './statusline-install';
import { tr } from '../shared/i18n';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const HOOK_SCRIPT = join(ROOT, 'mod', 'habblaud-gemini', 'hook.mjs');
const HOOK_MARK = /habblaud-gemini[\\/]+hook\.mjs/;
export const DEFAULT_PORT = 4747;
export const CONFIG_NAME = 'gemini-hook.json';

/** Eventos de observação do Gemini CLI (settings.json). */
export const CLI_EVENTS = ['SessionStart', 'SessionEnd', 'BeforeAgent', 'AfterAgent', 'BeforeTool', 'AfterTool', 'Notification'] as const;
/** Eventos de observação do Google Antigravity (config/hooks.json): sem PreToolUse para não interferir em permissões. */
export const ANTIGRAVITY_EVENTS = ['SessionStart', 'PreInvocation', 'PostToolUse', 'PostInvocation', 'Stop'] as const;
export const CLI_TIMEOUT_MS = 5_000;
export const ANTIGRAVITY_TIMEOUT_S = 5;
export const ANTIGRAVITY_HOOK_KEY = 'habblaud';

const USAGE = tr('Uso: npm run gemini:<install|uninstall|status> [-- opções]\n\n  install     acrescenta os hooks do Habblaud em settings.json (Gemini CLI) e config/hooks.json (Antigravity), com backup\n  uninstall   tira só os hooks do Habblaud de cada pasta (os outros hooks ficam)\n  status      mostra se os hooks estão lá e se o Habblaud está respondendo\n\nOpções:\n  --dry-run        mostra o que mudaria, sem gravar nada\n  --conta <id>     só a pasta desta conta (o nome da pasta, ex.: .gemini)\n  --port <n>       porta do Habblaud (padrão: HABBLAUD_PORT ou {0})\n  --node <caminho> o Node {1}+ que roda os hooks\n  -h, --help       mostra esta ajuda\n\nPastas: HABBLAUD_GEMINI_DIRS (lista separada por vírgula) ou GEMINI_CLI_HOME e ~/.gemini*.', [DEFAULT_PORT, MIN_NODE_MAJOR]);

type Rec = Record<string, unknown>;

function rec(v: unknown): Rec | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function hookCommand(scriptPath: string, nodeBin?: string, platform: NodeJS.Platform = process.platform): string {
  return `${nodeBin ? quoteHookPath(nodeBin, platform) : 'node'} ${quoteHookPath(scriptPath, platform)}`;
}

export function isOurHandler(h: unknown): boolean {
  const r = rec(h);
  return !!r && typeof r.command === 'string' && HOOK_MARK.test(r.command);
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  const r = rec(v);
  if (!r) return JSON.stringify(v) ?? 'null';
  return `{${Object.keys(r)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonical(r[k])}`)
    .join(',')}}`;
}

export function cliHandlerFor(command: string): Rec {
  return { name: 'habblaud', type: 'command', command, timeout: CLI_TIMEOUT_MS };
}

export function cliGroupFor(event: string, command: string): Rec {
  const handler = cliHandlerFor(command);
  if (event === 'BeforeTool' || event === 'AfterTool') return { matcher: '*', hooks: [handler] };
  return { hooks: [handler] };
}

export function antigravityHookSpec(command: string): Rec {
  const handler = { type: 'command', command, timeout: ANTIGRAVITY_TIMEOUT_S };
  return {
    SessionStart: [handler],
    PreInvocation: [handler],
    PostToolUse: [{ matcher: '*', hooks: [handler] }],
    PostInvocation: [handler],
    Stop: [handler],
  };
}

export type PlanAction =
  | { action: 'install'; file: Settings; message: string }
  | { action: 'uninstall'; file: Settings; message: string }
  | { action: 'none'; message: string }
  | { action: 'skip'; message: string };

function hooksOf(file: Settings): Rec | string {
  if (file.hooks !== undefined && !rec(file.hooks)) return tr('"hooks" em formato desconhecido; nada foi alterado');
  const hooks = rec(file.hooks) ?? {};
  for (const [event, list] of Object.entries(hooks)) {
    if (!Array.isArray(list)) return tr('"hooks.{0}" em formato desconhecido; nada foi alterado', [event]);
  }
  return hooks;
}

function ourPositions(list: unknown[]): Array<{ g: number; h: number }> {
  const out: Array<{ g: number; h: number }> = [];
  list.forEach((g, gi) => {
    const hooks = rec(g)?.hooks;
    if (Array.isArray(hooks)) hooks.forEach((h, hi) => isOurHandler(h) && out.push({ g: gi, h: hi }));
  });
  return out;
}

function removeAt(list: unknown[], positions: Array<{ g: number; h: number }>): unknown[] {
  const out = [...list];
  const byGroup = new Map<number, number[]>();
  for (const p of positions) byGroup.set(p.g, [...(byGroup.get(p.g) ?? []), p.h]);
  for (const g of [...byGroup.keys()].sort((a, b) => b - a)) {
    const group = rec(out[g])!;
    const drop = new Set(byGroup.get(g));
    const kept = (group.hooks as unknown[]).filter((_, i) => !drop.has(i));
    if (kept.length) out[g] = { ...group, hooks: kept };
    else out.splice(g, 1);
  }
  return out;
}

/** Plano de instalação no `settings.json` do Gemini CLI (preserva todas as outras chaves e hooks alheios). */
export function planCliInstall(file: Settings, command: string): PlanAction {
  const parsed = hooksOf(file);
  if (typeof parsed === 'string') return { action: 'skip', message: parsed };
  const hooks: Rec = { ...parsed };
  const added: string[] = [];
  const updated: string[] = [];
  for (const event of CLI_EVENTS) {
    const handler = cliHandlerFor(command);
    let list = [...((hooks[event] as unknown[] | undefined) ?? [])];
    const found = ourPositions(list);
    if (!found.length) {
      list.push(cliGroupFor(event, command));
      added.push(event);
    } else {
      const first = found[0];
      const group = rec(list[first.g])!;
      const handlers = [...(group.hooks as unknown[])];
      let changed = false;
      if (canonical(handlers[first.h]) !== canonical(handler)) {
        handlers[first.h] = handler;
        list[first.g] = { ...group, hooks: handlers };
        changed = true;
      }
      if (found.length > 1) {
        list = removeAt(list, found.slice(1));
        changed = true;
      }
      if (changed) updated.push(event);
    }
    hooks[event] = list;
  }
  if (!added.length && !updated.length) return { action: 'none', message: tr('já instalado') };
  const parts = [
    added.length ? (updated.length ? tr('instalado em {0}', [added.join(', ')]) : tr('instalado ({0} eventos)', [added.length])) : '',
    updated.length ? tr('atualizado em {0}', [updated.join(', ')]) : '',
  ].filter(Boolean);
  return { action: 'install', file: { ...file, hooks }, message: parts.join('; ') };
}

/** Plano de remoção no `settings.json` do Gemini CLI (tira só os handlers do Habblaud). */
export function planCliUninstall(file: Settings): PlanAction {
  const parsed = hooksOf(file);
  if (typeof parsed === 'string') return { action: 'skip', message: parsed };
  const hooks: Rec = { ...parsed };
  let removed = 0;
  for (const [event, raw] of Object.entries(hooks)) {
    const list = raw as unknown[];
    const found = ourPositions(list);
    if (!found.length) continue;
    const next = removeAt(list, found);
    removed += found.length;
    if (next.length) hooks[event] = next;
    else delete hooks[event];
  }
  if (!removed) return { action: 'none', message: tr('não estava instalado') };
  const next: Settings = { ...file };
  if (Object.keys(hooks).length) next.hooks = hooks;
  else delete next.hooks;
  return { action: 'uninstall', file: next, message: tr('hooks do Habblaud removidos') };
}

/** Plano de instalação no `config/hooks.json` do Google Antigravity (só mexe na chave `"habblaud"`). */
export function planAntigravityInstall(file: Settings, command: string): PlanAction {
  const spec = antigravityHookSpec(command);
  const prev = file[ANTIGRAVITY_HOOK_KEY];
  if (prev !== undefined && canonical(prev) === canonical(spec)) return { action: 'none', message: tr('já instalado') };
  return {
    action: 'install',
    file: { ...file, [ANTIGRAVITY_HOOK_KEY]: spec },
    message: prev === undefined ? tr('instalado ({0} eventos)', [ANTIGRAVITY_EVENTS.length]) : tr('atualizado'),
  };
}

/** Plano de remoção no `config/hooks.json` do Google Antigravity (remove só a chave `"habblaud"`). */
export function planAntigravityUninstall(file: Settings): PlanAction {
  if (!(ANTIGRAVITY_HOOK_KEY in file)) return { action: 'none', message: tr('não estava instalado') };
  const next: Settings = { ...file };
  delete next[ANTIGRAVITY_HOOK_KEY];
  return { action: 'uninstall', file: next, message: tr('hooks do Habblaud removidos') };
}

export function cliInstallState(file: Settings, command: string): { ok: string[]; outdated: string[]; missing: string[] } {
  const parsed = hooksOf(file);
  const hooks = typeof parsed === 'string' ? {} : parsed;
  const state = { ok: [] as string[], outdated: [] as string[], missing: [] as string[] };
  for (const event of CLI_EVENTS) {
    const list = (hooks[event] as unknown[] | undefined) ?? [];
    const found = ourPositions(list);
    if (!found.length) {
      state.missing.push(event);
      continue;
    }
    const group = rec(list[found[0].g])!;
    const h = rec((group.hooks as unknown[])[found[0].h])!;
    (canonical(h) === canonical(cliHandlerFor(command)) && found.length === 1 ? state.ok : state.outdated).push(event);
  }
  return state;
}

export function antigravityInstallState(file: Settings, command: string): 'ok' | 'outdated' | 'missing' {
  const cur = file[ANTIGRAVITY_HOOK_KEY];
  if (cur === undefined) return 'missing';
  return canonical(cur) === canonical(antigravityHookSpec(command)) ? 'ok' : 'outdated';
}

export function hasAntigravityLayout(dir: string): boolean {
  if (isDir(join(dir, 'config'))) return true;
  for (const sub of ANTIGRAVITY_DIRS) if (isDir(join(dir, sub))) return true;
  return false;
}

export function discoverGeminiHomes(env: NodeJS.ProcessEnv, home: string): { dirs: string[]; refused: string[] } {
  const dirs: string[] = [];
  const refused: string[] = [];
  for (const p of discoverGeminiDirs(env, home)) {
    // Contas isoladas do T3 Antigravity são acompanhadas direto pelos arquivos (sem gravar hooks dentro de ~/.t3/userdata).
    if (isT3AntigravityDir(p)) continue;
    (isClaudeDir(p) || isCodexHome(p) ? refused : dirs).push(p);
  }
  return { dirs, refused };
}

// ---------------------------------------------------------------------------------------------
// CLI & efeitos
// ---------------------------------------------------------------------------------------------

export interface HookConfig {
  port: number;
}

export interface RunOptions {
  command: 'install' | 'uninstall' | 'status';
  dryRun: boolean;
  account?: string;
  port: number;
  node?: string;
}

export interface Health {
  geminiEvents?: boolean;
}

export interface RunContext {
  env: NodeJS.ProcessEnv;
  home: string;
  now: Date;
  hookPath: string;
  out: (line: string) => void;
  health?: (port: number) => Promise<Health | undefined>;
  nodeProbe?: (bin: string | undefined) => string | undefined;
  nodeCandidates?: readonly string[];
}

class FatalError extends Error {}

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): RunOptions | 'help' {
  let command: RunOptions['command'] | undefined;
  let dryRun = false;
  let account: string | undefined;
  const envPort = Number.parseInt(env.HABBLAUD_PORT ?? '', 10);
  let port = Number.isInteger(envPort) && envPort > 0 && envPort < 65_536 ? envPort : DEFAULT_PORT;
  let node: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') return 'help';
    if (a === '--dry-run') dryRun = true;
    else if (a === '--conta') {
      account = argv[++i];
      if (!account) throw new FatalError(tr('--conta precisa do nome da pasta da conta (ex.: .gemini).'));
    } else if (a === '--port') {
      port = Number(argv[++i]);
      if (!Number.isInteger(port) || port <= 0 || port >= 65_536) throw new FatalError(tr('--port precisa de um número entre 1 e 65535.'));
    } else if (a === '--node') {
      node = argv[++i];
      if (!node || !isAbsolute(node)) throw new FatalError(tr('--node precisa do caminho absoluto de um Node 22+ (ex.: /opt/homebrew/bin/node).'));
    } else if ((a === 'install' || a === 'uninstall' || a === 'status') && !command) command = a;
    else throw new FatalError(tr('opção desconhecida: {0}\n\n{1}', [a, USAGE]));
  }
  if (!command) throw new FatalError(tr('diga o que fazer: install, uninstall ou status.\n\n{0}', [USAGE]));
  return { command, dryRun, account, port, ...(node ? { node } : {}) };
}

export function configPath(home: string): string {
  return join(home, '.habblaud', CONFIG_NAME);
}

export function readHookConfig(home: string): Partial<HookConfig> | undefined {
  try {
    const j = rec(JSON.parse(readFileSync(configPath(home), 'utf8')));
    if (!j) return undefined;
    const out: Partial<HookConfig> = {};
    if (typeof j.port === 'number') out.port = j.port;
    return out;
  } catch {
    return undefined;
  }
}

function writeHookConfig(home: string, cfg: HookConfig): boolean {
  const cur = readHookConfig(home);
  if (cur?.port === cfg.port) return false;
  mkdirSync(join(home, '.habblaud'), { recursive: true });
  writeFileSync(configPath(home), `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o644 });
  return true;
}

async function fetchHealth(port: number): Promise<Health | undefined> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1_500) });
    if (!res.ok) return undefined;
    return (await res.json()) as Health;
  } catch {
    return undefined;
  }
}

export async function run(opts: RunOptions, ctx: RunContext): Promise<number> {
  const { env, home, out } = ctx;
  const found = discoverGeminiHomes(env, home);
  for (const p of found.refused) out(tr('! {0}: não é uma pasta do Gemini; fica de fora.', [tildify(p, home)]));
  const dirs = opts.account ? found.dirs.filter((d) => basename(d) === opts.account) : found.dirs;
  if (!dirs.length) {
    out(
      opts.account
        ? tr('Nenhuma pasta do Gemini com o nome {0} (pastas encontradas: {1}).', [opts.account, found.dirs.map((d) => basename(d)).join(', ') || tr('nenhuma')])
        : tr('Nenhuma pasta do Gemini encontrada (~/.gemini ou GEMINI_CLI_HOME). Use HABBLAUD_GEMINI_DIRS se ela estiver em outro lugar.'),
    );
    return 1;
  }

  let nodeBin = opts.node;
  if (!nodeBin && ctx.nodeProbe) {
    const pick = chooseNode(ctx.nodeProbe, ctx.nodeCandidates ?? []);
    nodeBin = pick.bin;
    const login = pick.login ? `Node ${pick.login}` : tr('nenhum Node');
    if (pick.bin) out(tr('i O shell de login tem {0}; o hook precisa do {1}+ e vai usar {2} ({3}).', [login, MIN_NODE_MAJOR, tildify(pick.bin, home), pick.chosen]));
    else if ((nodeMajor(pick.login) ?? 0) < MIN_NODE_MAJOR) {
      out(tr('! O shell de login tem {0} e não achei um Node {1}+: os hooks podem falhar. Use --node <caminho de um Node {2}+>.', [login, MIN_NODE_MAJOR, MIN_NODE_MAJOR]));
    }
  }
  const command = hookCommand(ctx.hookPath, nodeBin);
  let failures = 0;

  for (const dir of dirs) {
    // 1. Gemini CLI: <dir>/settings.json
    const cliFile = join(dir, 'settings.json');
    const cliLabel = `${basename(dir)} Gemini CLI (${tildify(cliFile, home)})`;
    const cliRead = readSettings(cliFile);
    if ('error' in cliRead) {
      out(`✗ ${cliLabel}: ${cliRead.error}`);
      failures++;
    } else if (opts.command === 'status') {
      const st = cliInstallState(cliRead.settings, command);
      if (!st.ok.length && !st.outdated.length) out(tr('• {0}: não instalado', [cliLabel]));
      else {
        if (st.outdated.length) out(tr('! {0}: diferente do esperado em {1}; rode npm run gemini:install para atualizar', [cliLabel, st.outdated.join(', ')]));
        if (st.missing.length) out(tr('! {0}: faltando em {1}; rode npm run gemini:install', [cliLabel, st.missing.join(', ')]));
        out(tr('• {0}: instalado em {1} de {2} eventos', [cliLabel, st.ok.length + st.outdated.length, CLI_EVENTS.length]));
      }
    } else {
      const plan = opts.command === 'install' ? planCliInstall(cliRead.settings, command) : planCliUninstall(cliRead.settings);
      if (plan.action === 'none') out(`= ${cliLabel}: ${plan.message}`);
      else if (plan.action === 'skip') {
        out(`✗ ${cliLabel}: ${plan.message}`);
        failures++;
      } else if (opts.dryRun) {
        out(tr('~ {0}: {1} (simulação: nada gravado)', [cliLabel, plan.message]));
      } else {
        try {
          const backup = writeSettings(cliFile, plan.file, cliRead.raw, ctx.now);
          out(`✓ ${cliLabel}: ${plan.message}${backup ? tr(' · backup em {0}', [tildify(backup, home)]) : ''}`);
        } catch (err) {
          out(tr('✗ {0}: não consegui gravar ({1})', [cliLabel, (err as Error).message]));
          failures++;
        }
      }
    }

    // 2. Google Antigravity: <dir>/config/hooks.json (quando houver config/ ou antigravity*)
    const agyFile = join(dir, 'config', 'hooks.json');
    if (hasAntigravityLayout(dir) || existsSync(agyFile)) {
      const agyLabel = `${basename(dir)} Antigravity (${tildify(agyFile, home)})`;
      const agyRead = readSettings(agyFile);
      if ('error' in agyRead) {
        out(`✗ ${agyLabel}: ${agyRead.error}`);
        failures++;
      } else if (opts.command === 'status') {
        const st = antigravityInstallState(agyRead.settings, command);
        if (st === 'missing') out(tr('• {0}: não instalado', [agyLabel]));
        else if (st === 'outdated') out(tr('! {0}: desatualizado; rode npm run gemini:install para atualizar', [agyLabel]));
        else out(tr('• {0}: instalado ({1} eventos)', [agyLabel, ANTIGRAVITY_EVENTS.length]));
      } else {
        const plan = opts.command === 'install' ? planAntigravityInstall(agyRead.settings, command) : planAntigravityUninstall(agyRead.settings);
        if (plan.action === 'none') out(`= ${agyLabel}: ${plan.message}`);
        else if (plan.action === 'skip') {
          out(`✗ ${agyLabel}: ${plan.message}`);
          failures++;
        } else if (opts.dryRun) {
          out(tr('~ {0}: {1} (simulação: nada gravado)', [agyLabel, plan.message]));
        } else {
          try {
            if (opts.command === 'install') mkdirSync(dirname(agyFile), { recursive: true });
            const backup = writeSettings(agyFile, plan.file, agyRead.raw, ctx.now);
            out(`✓ ${agyLabel}: ${plan.message}${backup ? tr(' · backup em {0}', [tildify(backup, home)]) : ''}`);
          } catch (err) {
            out(tr('✗ {0}: não consegui gravar ({1})', [agyLabel, (err as Error).message]));
            failures++;
          }
        }
      }
    }
  }

  const cfgFile = tildify(configPath(home), home);
  if (opts.command === 'install') {
    const cfg: HookConfig = { port: opts.port };
    if (opts.dryRun) out(tr('~ configuração do hook ({0}): porta {1} (simulação: nada gravado)', [cfgFile, cfg.port]));
    else {
      try {
        if (writeHookConfig(home, cfg)) out(tr('✓ configuração do hook gravada em {0} (porta {1})', [cfgFile, cfg.port]));
        else out(tr('= configuração do hook ({0}): porta {1}', [cfgFile, cfg.port]));
      } catch (err) {
        out(tr('✗ não consegui gravar {0} ({1}): o hook usa a porta {2}', [cfgFile, (err as Error).message, DEFAULT_PORT]));
        failures++;
      }
    }
  }

  if (opts.command === 'status') {
    const cfg = readHookConfig(home);
    const port = cfg?.port ?? opts.port;
    const health = await (ctx.health ?? fetchHealth)(port);
    if (!health) out(tr('Habblaud em http://127.0.0.1:{0}: fora do ar (com ele parado, os hooks saem na hora).', [port]));
    else {
      const events = health.geminiEvents ? tr('recebendo os eventos do Gemini') : tr('no ar, mas sem a fonte do Gemini (os eventos são ignorados)');
      out(tr('Habblaud em http://127.0.0.1:{0}: {1}.', [port, events]));
    }
  }

  return failures ? 1 : 0;
}

function probeNode(bin: string | undefined): string | undefined {
  try {
    const opts = { encoding: 'utf8' as const, timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] as ['ignore', 'pipe', 'ignore'] };
    const out = bin
      ? execFileSync(bin, ['--version'], opts)
      : process.platform === 'win32'
        ? execFileSync('node', ['--version'], opts)
        : execFileSync(process.env.SHELL || '/bin/sh', ['-lc', 'node --version'], opts);
    return out.trim().split('\n').pop();
  } catch {
    return undefined;
  }
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed === 'help') {
    console.log(USAGE);
    return;
  }
  const home = process.env.HOME || homedir();
  process.exitCode = await run(parsed, {
    env: process.env,
    home,
    now: new Date(),
    hookPath: HOOK_SCRIPT,
    out: (l) => console.log(l),
    nodeProbe: probeNode,
    nodeCandidates: ['/opt/homebrew/bin/node', '/usr/local/bin/node', process.execPath],
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof FatalError ? tr('[gemini] Erro: {0}', [err.message]) : tr('[gemini] Erro inesperado: {0}', [String(err)]));
    process.exitCode = 1;
  });
}
