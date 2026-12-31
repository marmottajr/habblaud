// Encerra uma instância local do Habblaud que ficou rodando em segundo plano.
// Identifica primeiro quem escuta na porta e só envia SIGTERM se o comando for deste servidor.
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { readStopControl, type StopControlRecord } from '../server/stop-control';
import { tr } from '../shared/i18n';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PORT = 4747;
const WAIT_MS = 5_000;
const POLL_MS = 100;

class FatalError extends Error {}

export interface ExecResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface ProcessInfo {
  pid: number;
  ppid?: number;
  command: string;
  cwd?: string;
}

export interface StopContext {
  platform: NodeJS.Platform;
  root: string;
  getUid: () => number | undefined;
  exec: (cmd: string, args: string[]) => ExecResult;
  signal: (pid: number, signal: NodeJS.Signals) => void;
  forceKill: (pid: number) => void;
  readControl: (port: number) => StopControlRecord | undefined;
  requestStop: (port: number, token: string, host?: string) => Promise<boolean>;
  stopManagedService?: (control: StopControlRecord) => 'not-managed' | 'stopped' | 'failed';
  now: () => number;
  wait: (ms: number) => Promise<void>;
  out: (line: string) => void;
  err: (line: string) => void;
}

export function parseArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): { port: number; force: boolean } | 'help' {
  const envPort = Number.parseInt(env.HABBLAUD_PORT ?? '', 10);
  let port = Number.isInteger(envPort) && envPort > 0 && envPort < 65_536 ? envPort : DEFAULT_PORT;
  let force = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') return 'help';
    if (arg === '--force') {
      force = true;
    } else if (arg === '--port') {
      const value = argv[++i];
      port = Number(value);
      if (!value || !Number.isInteger(port) || port <= 0 || port >= 65_536) {
        throw new FatalError(tr('--port precisa de um número entre 1 e 65535.'));
      }
    } else {
      throw new FatalError(tr('opção desconhecida: {0}\n\n{1}', [arg, USAGE]));
    }
  }
  return { port, force };
}

const USAGE = tr(`Uso: npm run stop [-- opções]

Encerra uma instância do Habblaud que está usando a porta local.

Opções:
  --port <n>   porta do Habblaud (padrão: HABBLAUD_PORT ou {0})
  --force      encerra à força se o pedido normal não funcionar (pode pular a limpeza)
  -h, --help   mostra esta ajuda`, [DEFAULT_PORT]);

function defaultExec(cmd: string, args: string[]): ExecResult {
  const result = spawnSync(cmd, args, { encoding: 'utf8', timeout: 5_000, windowsHide: true });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr || result.error?.message || '' };
}

function pidsFrom(text: string): number[] {
  return [...new Set(text.split(/\s+/).map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0))];
}

function listeningPids(port: number, ctx: StopContext): number[] {
  if (ctx.platform === 'win32') {
    const result = ctx.exec('netstat.exe', ['-ano', '-p', 'tcp']);
    if (result.status === null) throw new FatalError(tr('Não consegui consultar a porta {0}: {1}', [port, result.stderr.trim()]));
    const pids: number[] = [];
    for (const line of result.stdout.split(/\r?\n/)) {
      const fields = line.trim().split(/\s+/);
      const local = fields[1] ?? '';
      if (fields[0]?.toUpperCase() !== 'TCP' || (fields[3] ?? '').toUpperCase() !== 'LISTENING' || !local.endsWith(`:${port}`)) continue;
      pids.push(...pidsFrom(fields[4] ?? ''));
    }
    return [...new Set(pids)];
  }
  const lsof = ctx.exec('lsof', ['-nP', '-t', `-iTCP:${port}`, '-sTCP:LISTEN']);
  const lsofPids = pidsFrom(lsof.stdout);
  if (lsof.status === 0 && lsofPids.length) return lsofPids;
  if (ctx.platform !== 'linux' && lsof.status === 1 && !lsof.stdout.trim() && !lsof.stderr.trim()) return [];
  // lsof is standard on macOS but optional on Linux; ss is supplied by iproute2.
  const ss = ctx.exec('ss', ['-H', '-ltnp', `sport = :${port}`]);
  if (ss.status === null) throw new FatalError(tr('Não consegui identificar quem usa a porta {0}: instale lsof ou ss.', [port]));
  if (ss.status !== 0) throw new FatalError(tr('Não consegui identificar quem usa a porta {0}; nada foi encerrado.', [port]));
  const pids: number[] = [];
  for (const match of ss.stdout.matchAll(/pid=(\d+)/g)) pids.push(Number(match[1]));
  if (ss.stdout.trim() && !pids.length) throw new FatalError(tr('Não consegui confirmar o processo que usa a porta {0}; nada foi encerrado.', [port]));
  return [...new Set(pids)];
}

function processInfo(pid: number, ctx: StopContext): ProcessInfo | undefined {
  if (ctx.platform === 'win32') {
    const result = ctx.exec('powershell.exe', [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      `$p = Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}'; if ($p) { [pscustomobject]@{ pid = $p.ProcessId; ppid = $p.ParentProcessId; command = $p.CommandLine } | ConvertTo-Json -Compress }`,
    ]);
    if (result.status !== 0 || !result.stdout.trim()) return undefined;
    try {
      const value = JSON.parse(result.stdout) as { pid: number; ppid: number; command: string | null };
      return { pid: value.pid, ppid: value.ppid, command: value.command ?? '' };
    } catch {
      return undefined;
    }
  }
  const ppidResult = ctx.exec('ps', ['-p', String(pid), '-o', 'ppid=']);
  const commandResult = ctx.exec('ps', ['-p', String(pid), '-o', 'command=']);
  if (ppidResult.status !== 0 || commandResult.status !== 0) return undefined;
  const ppid = Number(ppidResult.stdout.trim());
  const cwdResult = ctx.platform === 'linux'
    ? ctx.exec('readlink', ['-f', `/proc/${pid}/cwd`])
    : ctx.exec('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']);
  const cwd = ctx.platform === 'linux'
    ? cwdResult.stdout.trim()
    : cwdResult.stdout.split(/\r?\n/).find((line) => line.startsWith('n'))?.slice(1);
  return { pid, ...(Number.isInteger(ppid) ? { ppid } : {}), command: commandResult.stdout.trim(), ...(cwd ? { cwd } : {}) };
}

function isServerCommand(command: string): boolean {
  return /(?:^|[\\/\s"'])(?:dist[\\/]server[\\/]index\.js|server[\\/]index\.ts)(?=$|[\\/\s"'])/i.test(command);
}

function isHabblaud(info: ProcessInfo, ctx: StopContext): boolean {
  if (!isServerCommand(info.command)) return false;
  return ctx.platform === 'win32' || info.cwd === ctx.root;
}

function commandArgs(command: string): string[] {
  return [...command.matchAll(/"([^"\\]*(?:\\.[^"\\]*)*)"|'([^']*)'|([^\s]+)/g)]
    .map((match) => (match[1] ?? match[2] ?? match[3] ?? '').replace(/\\(["\\])/g, '$1'));
}

function isTsxExecutable(arg: string): boolean {
  const normalized = arg.replace(/\\/g, '/').toLowerCase();
  return /(?:^|\/)tsx(?:\.cmd)?$/.test(normalized) || /(?:^|\/)tsx\/dist\/cli\.(?:mjs|cjs|js)$/.test(normalized);
}

function isTsxRunner(args: string[]): boolean {
  const first = (args[0] ?? '').replace(/\\/g, '/').toLowerCase().split('/').pop() ?? '';
  return isTsxExecutable(args[0] ?? '') || (/^node(?:\.exe)?$/.test(first) && isTsxExecutable(args[1] ?? ''));
}

function isDevWatcher(info: ProcessInfo, ctx: StopContext): boolean {
  if (ctx.platform !== 'win32' && info.cwd !== ctx.root) return false;
  const args = commandArgs(info.command);
  if (!isTsxRunner(args)) return false;
  const tsxIndex = args.findIndex(isTsxExecutable);
  const tail = args.slice(tsxIndex + 1);
  return tail.includes('watch') && tail.some((arg) => /^(?:\.\/)?server[\\/]index\.ts$/i.test(arg));
}

function isAllowedRunner(info: ProcessInfo): boolean {
  const args = commandArgs(info.command);
  const executable = (args[0] ?? '').replace(/\\/g, '/').toLowerCase().split('/').pop() ?? '';
  if (/^(?:npm|npm\.cmd|npm\.exe|sh|bash|zsh)$/.test(executable)) return true;
  return isTsxRunner(args);
}

function targetFor(listener: ProcessInfo, ctx: StopContext): ProcessInfo {
  let current = listener;
  for (let depth = 0; depth < 12 && current.ppid && current.ppid > 1; depth++) {
    const parent = processInfo(current.ppid, ctx);
    if (!parent) break;
    if (isDevWatcher(parent, ctx)) return parent;
    if (isHabblaud(parent, ctx) || !isAllowedRunner(parent)) break;
    current = parent;
  }
  return listener;
}

function stopDevWatcher(control: StopControlRecord, ctx: StopContext): void {
  const server = processInfo(control.pid, ctx);
  const target = server ? targetFor(server, ctx) : undefined;
  let watcher = target && target.pid !== control.pid ? target : undefined;
  let current = control.parentPid > 1 ? processInfo(control.parentPid, ctx) : undefined;
  for (let depth = 0; !watcher && current && depth < 12; depth++) {
    if (isDevWatcher(current, ctx)) watcher = current;
    else if (isHabblaud(current, ctx) || !isAllowedRunner(current)) break;
    else current = current.ppid && current.ppid > 1 ? processInfo(current.ppid, ctx) : undefined;
  }
  if (!watcher || !isDevWatcher(watcher, ctx)) return;
  if (ctx.platform === 'win32') ctx.forceKill(watcher.pid);
  else ctx.signal(watcher.pid, 'SIGTERM');
}

function localStopHost(host?: string): string {
  if (!host || host === '0.0.0.0') return '127.0.0.1';
  if (host === '::') return '[::1]';
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

async function defaultRequestStop(port: number, token: string, host?: string): Promise<boolean> {
  try {
    const response = await fetch(`http://${localStopHost(host)}:${port}/api/_stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Habblaud-Stop-Token': token },
      body: '{}',
      signal: AbortSignal.timeout(1_500),
    });
    return response.status === 202;
  } catch {
    return false;
  }
}

function habblaudStillListening(port: number, ctx: StopContext): boolean {
  const pids = listeningPids(port, ctx);
  return pids.some((pid) => {
    const info = processInfo(pid, ctx);
    return !info || isHabblaud(info, ctx);
  });
}

async function waitForServerDown(port: number, ctx: StopContext): Promise<boolean> {
  const deadline = ctx.now() + WAIT_MS;
  while (ctx.now() < deadline) {
    await ctx.wait(POLL_MS);
    if (!habblaudStillListening(port, ctx)) return true;
  }
  return false;
}

function defaultDataDir(env: NodeJS.ProcessEnv): string {
  const home = env.HOME || homedir();
  return resolve(env.HABBLAUD_DATA_DIR?.trim() || join(home, '.habblaud'));
}

function processAncestors(info: ProcessInfo, ctx: StopContext): Set<number> {
  const pids = new Set([info.pid]);
  let current = info;
  for (let depth = 0; depth < 12 && current.ppid && current.ppid > 1; depth++) {
    const parent = processInfo(current.ppid, ctx);
    if (!parent) break;
    if (isHabblaud(parent, ctx) || !isAllowedRunner(parent)) break;
    pids.add(parent.pid);
    current = parent;
  }
  return pids;
}

function launchdProcessCandidates(info: ProcessInfo, ctx: StopContext): Set<number> {
  const pids = new Set<number>();
  let current = info;
  for (let depth = 0; depth < 12; depth++) {
    const npmServer = current.cwd === ctx.root && /\bnpm(?:\.cmd)?\s+(?:start|run\s+dev)\b/i.test(current.command);
    if (isHabblaud(current, ctx) || isDevWatcher(current, ctx) || npmServer) pids.add(current.pid);
    if (!current.ppid || current.ppid <= 1) break;
    const parent = processInfo(current.ppid, ctx);
    if (!parent) break;
    if (isHabblaud(parent, ctx) || !isAllowedRunner(parent)) break;
    current = parent;
  }
  return pids;
}

function launchdService(control: StopControlRecord, ctx: StopContext): 'not-managed' | 'stopped' | 'failed' {
  const listed = ctx.exec('launchctl', ['list']);
  if (listed.status !== 0) return 'not-managed';
  const server = processInfo(control.pid, ctx);
  if (!server) return 'not-managed';
  const candidates = launchdProcessCandidates(server, ctx);
  const job = listed.stdout.split(/\r?\n/).map((line) => line.trim().split(/\s+/)).find((fields) => {
    const pid = Number(fields[0]);
    return fields.length >= 3 && Number.isInteger(pid) && candidates.has(pid);
  });
  if (!job) return 'not-managed';
  const label = job[job.length - 1];
  const uid = ctx.getUid();
  if (!label || uid === undefined) return 'failed';
  const domain = `gui/${uid}/${label}`;
  const details = ctx.exec('launchctl', ['print', domain]);
  const info = details.stdout;
  const workingDirectory = info.split(/\r?\n/).find((line) => line.trimStart().startsWith('working directory ='))?.split('=').slice(1).join('=').trim().replace(/^['"]|['"]$/g, '');
  const commandLooksLikeHabblaud = /(?:npm(?:\.exe)?[\s\S]{0,160}\bstart\b|(?:dist[\\/]server[\\/]index\.js|server[\\/]index\.ts))/i.test(info);
  if (details.status !== 0 || workingDirectory !== ctx.root || !commandLooksLikeHabblaud) return 'failed';
  return ctx.exec('launchctl', ['bootout', `gui/${uid}/${label}`]).status === 0 ? 'stopped' : 'failed';
}

function systemdService(control: StopControlRecord, ctx: StopContext): 'not-managed' | 'stopped' | 'failed' {
  const server = processInfo(control.pid, ctx);
  if (!server) return 'not-managed';
  const show = ctx.exec('systemctl', ['--user', 'show', 'habblaud.service', '--property=MainPID', '--property=ExecStart', '--property=WorkingDirectory']);
  if (show.status !== 0) return 'not-managed';
  const values = new Map(show.stdout.split(/\r?\n/).map((line) => {
    const i = line.indexOf('=');
    return i > 0 ? [line.slice(0, i), line.slice(i + 1)] as const : ['', ''] as const;
  }).filter(([key]) => !!key));
  const mainPid = Number(values.get('MainPID'));
  const managedPids = processAncestors(server, ctx);
  if (!Number.isInteger(mainPid) || mainPid <= 1 || !managedPids.has(mainPid)) return 'not-managed';
  const entry = values.get('ExecStart') ?? '';
  if (values.get('WorkingDirectory') !== ctx.root || !/dist[\\/]server[\\/]index\.js/.test(entry)) return 'failed';
  return ctx.exec('systemctl', ['--user', 'stop', 'habblaud.service']).status === 0 ? 'stopped' : 'failed';
}

export function stopManagedService(control: StopControlRecord, ctx: StopContext): 'not-managed' | 'stopped' | 'failed' {
  if (ctx.platform === 'darwin') return launchdService(control, ctx);
  if (ctx.platform === 'linux') return systemdService(control, ctx);
  return 'not-managed';
}

function defaultForceKill(pid: number, platform: NodeJS.Platform, runExec: (cmd: string, args: string[]) => ExecResult): void {
  if (platform === 'win32') {
    const result = runExec('taskkill.exe', ['/PID', String(pid), '/F']);
    if (result.status !== 0) throw new FatalError(tr('Não consegui encerrar à força o processo {0}: {1}', [pid, result.stderr.trim() || result.stdout.trim() || String(result.status)]));
    return;
  }
  process.kill(pid, 'SIGKILL');
}

function defaultContext(): StopContext {
  const ctx: StopContext = {
    platform: process.platform,
    root: ROOT,
    getUid: () => typeof process.getuid === 'function' ? process.getuid() : undefined,
    exec: defaultExec,
    signal: (pid, signal) => process.kill(pid, signal),
    forceKill: (pid) => defaultForceKill(pid, process.platform, defaultExec),
    readControl: (port) => readStopControl(defaultDataDir(process.env), port),
    requestStop: defaultRequestStop,
    now: Date.now,
    wait: (ms) => new Promise((ok) => setTimeout(ok, ms)),
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  };
  ctx.stopManagedService = (control) => stopManagedService(control, ctx);
  return ctx;
}

export async function run(port: number, ctx: StopContext = defaultContext(), force = false): Promise<number> {
  const control = ctx.readControl(port);
  let gracefulRequested = false;
  let stopped = false;
  if (control?.root === ctx.root) {
    const managed = ctx.stopManagedService?.(control) ?? 'not-managed';
    if (managed === 'failed') {
      ctx.err(tr('Encontrei um serviço do Habblaud, mas não consegui pará-lo pelo gerenciador do sistema; nada foi encerrado.', []));
      return 1;
    }
    if (managed === 'stopped') {
      stopped = await waitForServerDown(port, ctx);
      if (stopped) {
        ctx.out(tr('Habblaud encerrado na porta {0}.', [port]));
        return 0;
      }
    } else {
      gracefulRequested = await ctx.requestStop(port, control.token, control.host);
      if (gracefulRequested) {
        stopDevWatcher(control, ctx);
        stopped = await waitForServerDown(port, ctx);
        if (stopped) {
          ctx.out(tr('Habblaud encerrado na porta {0}.', [port]));
          return 0;
        }
      }
    }
  }

  const pids = listeningPids(port, ctx);
  if (!pids.length) {
    ctx.out(tr('Não há Habblaud rodando na porta {0}.', [port]));
    return 0;
  }

  const listeners = pids.map((pid) => processInfo(pid, ctx)).filter((x): x is ProcessInfo => !!x);
  const unknown = listeners.find((info) => !isHabblaud(info, ctx));
  if (listeners.length !== pids.length || unknown) {
    const pid = unknown?.pid ?? pids.find((x) => !listeners.some((info) => info.pid === x)) ?? pids[0];
    ctx.err(tr('A porta {0} está em uso pelo processo {1}, que não consegui confirmar como Habblaud; nada foi encerrado.', [port, pid]));
    return 1;
  }

  if (control?.root !== ctx.root && ctx.stopManagedService) {
    for (const listener of listeners) {
      const candidate: StopControlRecord = {
        pid: listener.pid,
        parentPid: listener.ppid ?? 1,
        port,
        root: ctx.root,
        token: '',
      };
      const managed = ctx.stopManagedService(candidate);
      if (managed === 'failed') {
        ctx.err(tr('Encontrei um serviço do Habblaud, mas não consegui pará-lo pelo gerenciador do sistema; nada foi encerrado.', []));
        return 1;
      }
      if (managed === 'stopped') {
        if (await waitForServerDown(port, ctx)) {
          ctx.out(tr('Habblaud encerrado na porta {0}.', [port]));
          return 0;
        }
        ctx.err(tr('Pedi o encerramento do Habblaud na porta {0}, mas ele continua ativo; nada foi forçado.', [port]));
        return 1;
      }
    }
  }

  if (ctx.platform === 'win32' && !force) {
    ctx.err(tr('Esta instância do Habblaud não confirmou a parada normal; use npm run stop -- --force para encerrar o processo à força.'));
    return 1;
  }

  if (!gracefulRequested && ctx.platform !== 'win32') {
    const targets = [...new Map(listeners.map((listener) => {
      const target = targetFor(listener, ctx);
      return [target.pid, target] as const;
    })).values()];
    for (const target of targets) {
      const current = processInfo(target.pid, ctx);
      if (!current || !isHabblaud(current, ctx)) {
        ctx.err(tr('O processo {0} mudou desde a verificação; nada foi encerrado.', [target.pid]));
        return 1;
      }
      try {
        ctx.signal(target.pid, 'SIGTERM');
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ESRCH') throw new FatalError(tr('Não consegui pedir ao processo {0} para encerrar: {1}', [target.pid, String(error)]));
      }
    }
  }

  // A tentativa autenticada já aguardou até WAIT_MS; não repete a espera antes de --force.
  if (!stopped && !gracefulRequested) {
    stopped = await waitForServerDown(port, ctx);
    if (stopped) {
      ctx.out(tr('Habblaud encerrado na porta {0}.', [port]));
      return 0;
    }
  }
  if (!force) {
    ctx.err(tr('Pedi o encerramento do Habblaud na porta {0}, mas ele continua ativo; nada foi forçado.', [port]));
    return 1;
  }

  const remaining = listeningPids(port, ctx);
  const stillRunning = remaining.map((pid) => processInfo(pid, ctx)).filter((x): x is ProcessInfo => !!x);
  if (stillRunning.length !== remaining.length || stillRunning.some((info) => !isHabblaud(info, ctx))) {
    ctx.err(tr('A porta {0} está em uso por um processo que não consegui confirmar como Habblaud; nada foi encerrado à força.', [port]));
    return 1;
  }
  if (ctx.platform === 'win32' && (!control || control.root !== ctx.root || stillRunning.some((info) => info.pid !== control.pid))) {
    ctx.err(tr('A porta {0} está em uso por um processo que não consegui confirmar como Habblaud; nada foi encerrado à força.', [port]));
    return 1;
  }
  const forceTargets = new Map<number, ProcessInfo>();
  for (const listener of stillRunning) {
    const watcher = targetFor(listener, ctx);
    forceTargets.set(watcher.pid, watcher);
    forceTargets.set(listener.pid, listener);
  }
  for (const target of forceTargets.values()) {
    const current = processInfo(target.pid, ctx);
    if (!current || !isHabblaud(current, ctx)) {
      ctx.err(tr('O processo {0} mudou desde a verificação; nada foi encerrado à força.', [target.pid]));
      return 1;
    }
    try {
      ctx.forceKill(target.pid);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
    }
  }
  if (await waitForServerDown(port, ctx)) {
    ctx.out(tr('Habblaud encerrado à força na porta {0}.', [port]));
    return 0;
  }
  ctx.err(tr('O Habblaud continua ativo na porta {0} mesmo após a parada forçada.', [port]));
  return 1;
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed === 'help') {
    console.log(USAGE);
    return;
  }
  process.exitCode = await run(parsed.port, defaultContext(), parsed.force);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof FatalError ? tr('[stop] Erro: {0}', [error.message]) : tr('[stop] Erro inesperado: {0}', [String(error)]));
    process.exitCode = 1;
  });
}
