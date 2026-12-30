// npm run stop: localiza e confirma o listener antes de pedir ou forçar a parada (sem processos reais).
import { describe, expect, it } from 'vitest';
import { parseArgs, run, stopManagedService, type ExecResult, type ProcessInfo, type StopContext } from '../../scripts/server-stop';
import type { StopControlRecord } from '../stop-control';

const ROOT = '/repo/habblaud';

function context(
  records: ProcessInfo[],
  listenerPids = records.length ? [records[0].pid] : [],
  options: { platform?: NodeJS.Platform; control?: StopControlRecord; ignoreTerm?: boolean } = {},
): { ctx: StopContext; signals: number[]; forced: number[]; lines: string[]; setListening: (value: boolean) => void } {
  let listening = true;
  let now = 0;
  const signals: number[] = [];
  const forced: number[] = [];
  const lines: string[] = [];
  const byPid = new Map(records.map((info) => [info.pid, info]));
  const ctx: StopContext = {
    platform: options.platform ?? 'darwin',
    root: ROOT,
    getUid: () => 501,
    exec(cmd, args): ExecResult {
      if (cmd === 'netstat.exe') {
        const pid = listenerPids[0];
        return listening && pid ? { status: 0, stdout: ` TCP 127.0.0.1:4747 0.0.0.0:0 LISTENING ${pid}\n`, stderr: '' } : { status: 0, stdout: '', stderr: '' };
      }
      if (cmd === 'powershell.exe') {
        const pid = Number(args[args.indexOf('-Command') + 1]?.match(/ProcessId = (\d+)/)?.[1]);
        const info = byPid.get(pid);
        return info
          ? { status: 0, stdout: JSON.stringify({ pid, ppid: info.ppid ?? 1, command: info.command }), stderr: '' }
          : { status: 1, stdout: '', stderr: '' };
      }
      if (cmd === 'lsof' && args.includes('-t')) {
        return listening && listenerPids.length ? { status: 0, stdout: `${listenerPids.join('\n')}\n`, stderr: '' } : { status: 1, stdout: '', stderr: '' };
      }
      if (cmd === 'ss') {
        const pid = listenerPids[0];
        return listening && pid
          ? { status: 0, stdout: `LISTEN 0 4096 0.0.0.0:4747 0.0.0.0:* users:(("node",pid=${pid},fd=20))\n`, stderr: '' }
          : { status: 0, stdout: '', stderr: '' };
      }
      if (cmd === 'lsof' && args.includes('cwd')) {
        const pid = Number(args[args.indexOf('-p') + 1]);
        const info = byPid.get(pid);
        return info?.cwd ? { status: 0, stdout: `p${pid}\nfcwd\nn${info.cwd}\n`, stderr: '' } : { status: 1, stdout: '', stderr: '' };
      }
      if (cmd === 'readlink') {
        const pid = Number(args[1]?.match(/^\/proc\/(\d+)\/cwd$/)?.[1]);
        const info = byPid.get(pid);
        return info?.cwd ? { status: 0, stdout: `${info.cwd}\n`, stderr: '' } : { status: 1, stdout: '', stderr: '' };
      }
      if (cmd === 'ps') {
        const pid = Number(args[args.indexOf('-p') + 1]);
        const info = byPid.get(pid);
        if (!info) return { status: 1, stdout: '', stderr: '' };
        return args.includes('ppid=')
          ? { status: 0, stdout: `${info.ppid ?? 1}\n`, stderr: '' }
          : { status: 0, stdout: `${info.command}\n`, stderr: '' };
      }
      throw new Error(`comando inesperado: ${cmd} ${args.join(' ')}`);
    },
    signal(pid, signal) {
      expect(signal).toBe('SIGTERM');
      signals.push(pid);
      if (!options.ignoreTerm) listening = false;
    },
    forceKill(pid) {
      forced.push(pid);
      listening = false;
    },
    readControl: () => options.control,
    requestStop: async (port, token) => {
      expect(port).toBe(4747);
      expect(token).toBe(options.control?.token);
      listening = false;
      return true;
    },
    now: () => now,
    wait: async (ms) => { now += ms; },
    out: (line) => lines.push(line),
    err: (line) => lines.push(line),
  };
  return { ctx, signals, forced, lines, setListening: (value) => { listening = value; } };
}

describe('server-stop.ts: parseArgs', () => {
  it('usa HABBLAUD_PORT, aceita --port e valida o intervalo', () => {
    expect(parseArgs([], { HABBLAUD_PORT: '4850' })).toEqual({ port: 4850, force: false });
    expect(parseArgs(['--port', '4747', '--force'], { HABBLAUD_PORT: '4850' })).toEqual({ port: 4747, force: true });
    expect(parseArgs([], {})).toEqual({ port: 4747, force: false });
    expect(() => parseArgs(['--port', '65536'])).toThrow('1 e 65535');
  });
});

describe('server-stop.ts: run', () => {
  it('pede SIGTERM somente ao Habblaud confirmado na porta', async () => {
    const s = context([{ pid: 101, ppid: 1, command: 'node dist/server/index.js', cwd: ROOT }]);
    expect(await run(4850, s.ctx)).toBe(0);
    expect(s.signals).toEqual([101]);
    expect(s.lines).toContain('Habblaud encerrado na porta 4850.');
  });

  it('recusa a porta de outro programa sem enviar sinal', async () => {
    const s = context([{ pid: 202, ppid: 1, command: 'node unrelated.js', cwd: ROOT }]);
    expect(await run(4747, s.ctx)).toBe(1);
    expect(s.signals).toEqual([]);
    expect(s.lines.join('\n')).toContain('nada foi encerrado');
  });

  it('no Linux não confunde listener sem PID visível com porta livre', async () => {
    const s = context([], [], { platform: 'linux' });
    const baseExec = s.ctx.exec;
    s.ctx.exec = (cmd, args) => {
      if (cmd === 'lsof') return { status: 1, stdout: '', stderr: '' };
      if (cmd === 'ss') return { status: 0, stdout: 'LISTEN 0 4096 0.0.0.0:4747 0.0.0.0:* users:(("docker-proxy"))\n', stderr: '' };
      return baseExec(cmd, args);
    };
    await expect(run(4747, s.ctx)).rejects.toThrow('Não consegui confirmar o processo que usa a porta 4747');
    expect(s.signals).toEqual([]);
  });

  it('encerra o supervisor tsx watch para que ele não reinicie o servidor dev', async () => {
    const s = context([
      { pid: 303, ppid: 304, command: 'node server/index.ts --dev', cwd: ROOT },
      { pid: 304, ppid: 1, command: 'node node_modules/tsx/dist/cli.mjs watch server/index.ts --dev', cwd: ROOT },
    ]);
    expect(await run(4747, s.ctx)).toBe(0);
    expect(s.signals).toEqual([304]);
  });

  it('não trata texto citado por um shell como argumentos do watcher', async () => {
    const s = context([
      { pid: 313, ppid: 314, command: 'node server/index.ts --dev', cwd: ROOT },
      { pid: 314, ppid: 1, command: `bash -c 'echo tsx watch server/index.ts'`, cwd: ROOT },
    ]);
    expect(await run(4747, s.ctx)).toBe(0);
    expect(s.signals).toEqual([313]);
  });

  it('não identifica outro script Node como watcher por argumentos que ele recebeu', async () => {
    const s = context([
      { pid: 316, ppid: 317, command: 'node server/index.ts --dev', cwd: ROOT },
      { pid: 317, ppid: 1, command: 'node helper.js node_modules/tsx/dist/cli.mjs watch server/index.ts', cwd: ROOT },
    ]);
    expect(await run(4747, s.ctx)).toBe(0);
    expect(s.signals).toEqual([316]);
  });

  it('não atravessa outro servidor Habblaud para encerrar uma instância externa', async () => {
    const s = context([
      { pid: 323, ppid: 324, command: 'node server/index.ts --dev', cwd: ROOT },
      { pid: 324, ppid: 325, command: 'bash -c npm run dev', cwd: ROOT },
      { pid: 325, ppid: 1, command: 'node dist/server/index.js', cwd: ROOT },
    ]);
    expect(await run(4747, s.ctx)).toBe(0);
    expect(s.signals).toEqual([323]);
  });

  it('uma versão antiga no Windows não tenta uma parada insegura sem canal local', async () => {
    const s = context([{ pid: 404, ppid: 1, command: 'node dist/server/index.js' }], [404], { platform: 'win32' });
    expect(await run(4747, s.ctx)).toBe(1);
    expect(s.signals).toEqual([]);
    expect(s.lines.join('\n')).toContain('não confirmou a parada normal');
  });

  it('uma instância nova no Windows encerra pelo canal, sem sinal de processo', async () => {
    const control = { pid: 405, parentPid: 1, port: 4747, root: ROOT, token: 'b'.repeat(64) };
    const s = context([], [], { platform: 'win32', control });
    expect(await run(4747, s.ctx)).toBe(0);
    expect(s.signals).toEqual([]);
    expect(s.lines).toContain('Habblaud encerrado na porta 4747.');
  });

  it('passa ao canal local o endereço de bind gravado no controle', async () => {
    const control = { pid: 405, parentPid: 1, port: 4747, root: ROOT, host: '::1', token: 'b'.repeat(64) };
    const s = context([], [], { platform: 'win32', control });
    let requestedHost: string | undefined;
    s.ctx.requestStop = async (_port, _token, host) => { requestedHost = host; return true; };
    expect(await run(4747, s.ctx)).toBe(0);
    expect(requestedHost).toBe('::1');
  });

  it('para pelo gerenciador do sistema quando o Habblaud é supervisionado', async () => {
    const control = { pid: 409, parentPid: 1, port: 4747, root: ROOT, token: 'e'.repeat(64) };
    const s = context([{ pid: 409, ppid: 1, command: 'node dist/server/index.js', cwd: ROOT }], undefined, { control });
    s.ctx.stopManagedService = () => {
      s.setListening(false);
      return 'stopped';
    };
    s.ctx.requestStop = async () => { throw new Error('não deve usar o endpoint direto'); };
    expect(await run(4747, s.ctx)).toBe(0);
    expect(s.signals).toEqual([]);
    expect(s.forced).toEqual([]);
    expect(s.lines).toContain('Habblaud encerrado na porta 4747.');
  });

  it('sem arquivo de controle para a unit systemd antes de enviar SIGTERM', async () => {
    const s = context([{ pid: 412, ppid: 1, command: 'node dist/server/index.js', cwd: ROOT }], [412], { platform: 'linux' });
    const calls: string[][] = [];
    const baseExec = s.ctx.exec;
    s.ctx.exec = (cmd, args) => {
      if (cmd === 'systemctl' && args.includes('show')) {
        return { status: 0, stdout: `MainPID=412\nExecStart={ path=/usr/bin/node ; argv[]=/usr/bin/node ${ROOT}/dist/server/index.js ; }\nWorkingDirectory=${ROOT}\n`, stderr: '' };
      }
      if (cmd === 'systemctl' && args.includes('stop')) {
        calls.push(args);
        s.setListening(false);
        return { status: 0, stdout: '', stderr: '' };
      }
      return baseExec(cmd, args);
    };
    s.ctx.stopManagedService = (control) => stopManagedService(control, s.ctx);

    expect(await run(4747, s.ctx)).toBe(0);
    expect(calls).toEqual([['--user', 'stop', 'habblaud.service']]);
    expect(s.signals).toEqual([]);
  });

  it('no Windows encerra o supervisor tsx depois que o servidor dev fecha', async () => {
    const control = { pid: 408, parentPid: 409, port: 4747, root: ROOT, token: 'c'.repeat(64) };
    const s = context([
      { pid: 408, ppid: 409, command: 'node server/index.ts --dev' },
      { pid: 409, ppid: 1, command: 'node node_modules/tsx/dist/cli.mjs watch server/index.ts --dev' },
    ], [408], { platform: 'win32', control });
    expect(await run(4747, s.ctx)).toBe(0);
    expect(s.signals).toEqual([]);
    expect(s.forced).toEqual([409]);
  });

  it('com --force encerra um processo POSIX que não respondeu ao SIGTERM', async () => {
    const s = context([{ pid: 406, ppid: 1, command: 'node dist/server/index.js', cwd: ROOT }], undefined, { ignoreTerm: true });
    expect(await run(4747, s.ctx, true)).toBe(0);
    expect(s.signals).toEqual([406]);
    expect(s.forced).toEqual([406]);
    expect(s.lines).toContain('Habblaud encerrado à força na porta 4747.');
  });

  it('não repete a espera após o canal autenticado aceitar a parada', async () => {
    const control = { pid: 410, parentPid: 1, port: 4747, root: ROOT, token: 'd'.repeat(64) };
    const s = context([{ pid: 410, ppid: 1, command: 'node dist/server/index.js', cwd: ROOT }], [410], { control, ignoreTerm: true });
    const waits: number[] = [];
    s.ctx.requestStop = async () => true;
    const wait = s.ctx.wait;
    s.ctx.wait = async (ms) => { waits.push(ms); await wait(ms); };
    expect(await run(4747, s.ctx, true)).toBe(0);
    expect(waits.filter((ms) => ms === 100)).toHaveLength(51);
    expect(s.forced).toEqual([410]);
  });

  it('no Windows recusa --force sem controle que confirme PID e raiz', async () => {
    const s = context([{ pid: 407, ppid: 1, command: 'node dist/server/index.js' }], [407], { platform: 'win32', ignoreTerm: true });
    expect(await run(4747, s.ctx, true)).toBe(1);
    expect(s.signals).toEqual([]);
    expect(s.forced).toEqual([]);
    expect(s.lines.join('\n')).toContain('nada foi encerrado à força');
  });

  it('no Windows recusa --force quando o controle pertence a outra raiz', async () => {
    const control = { pid: 411, parentPid: 1, port: 4747, root: '/other/project', token: 'f'.repeat(64) };
    const s = context([{ pid: 411, ppid: 1, command: 'node dist/server/index.js' }], [411], { platform: 'win32', control, ignoreTerm: true });
    expect(await run(4747, s.ctx, true)).toBe(1);
    expect(s.forced).toEqual([]);
  });

  it('quando não há listener, informa que nada precisa ser encerrado', async () => {
    const s = context([]);
    expect(await run(4747, s.ctx)).toBe(0);
    expect(s.signals).toEqual([]);
    expect(s.lines.join('\n')).toContain('Não há Habblaud rodando');
  });
});

describe('server-stop.ts: serviço macOS supervisionado', () => {
  it('descarrega somente o LaunchAgent cujo PID e pasta correspondem à instância', () => {
    const s = context([
      { pid: 501, ppid: 502, command: 'node dist/server/index.js', cwd: ROOT },
      { pid: 502, ppid: 1, command: '/opt/homebrew/bin/npm start', cwd: ROOT },
    ], [501]);
    const calls: string[][] = [];
    const baseExec = s.ctx.exec;
    s.ctx.exec = (cmd, args) => {
      if (cmd === 'launchctl' && args[0] === 'list') {
        return { status: 0, stdout: `502 0 com.habblaud.server\n`, stderr: '' };
      }
      if (cmd === 'launchctl' && args[0] === 'print') {
        return { status: 0, stdout: `program = /opt/homebrew/bin/npm\narguments = {\n  start\n}\nworking directory = ${ROOT}\n`, stderr: '' };
      }
      if (cmd === 'launchctl' && args[0] === 'bootout') {
        calls.push(args);
        return { status: 0, stdout: '', stderr: '' };
      }
      return baseExec(cmd, args);
    };
    const control = { pid: 501, parentPid: 502, port: 4747, root: ROOT, token: 'a'.repeat(64) };
    expect(stopManagedService(control, s.ctx)).toBe('stopped');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[1]).toMatch(/^gui\/\d+\/com\.habblaud\.server$/);
  });

  it('não descarrega LaunchAgent com outra pasta', () => {
    const s = context([
      { pid: 503, ppid: 504, command: 'node dist/server/index.js', cwd: ROOT },
      { pid: 504, ppid: 1, command: '/opt/homebrew/bin/npm start', cwd: ROOT },
    ], [503]);
    const baseExec = s.ctx.exec;
    s.ctx.exec = (cmd, args) => cmd === 'launchctl' && args[0] === 'list'
      ? { status: 0, stdout: '504 0 com.habblaud.server\n', stderr: '' }
      : cmd === 'launchctl' && args[0] === 'print'
        ? { status: 0, stdout: 'program = /opt/homebrew/bin/npm\narguments = { start }\nworking directory = /another/project\n', stderr: '' }
        : baseExec(cmd, args);
    const control = { pid: 503, parentPid: 504, port: 4747, root: ROOT, token: 'b'.repeat(64) };
    expect(stopManagedService(control, s.ctx)).toBe('failed');
  });

  it('não encontra o LaunchAgent de um servidor Habblaud ancestral', () => {
    const s = context([
      { pid: 505, ppid: 506, command: 'node dist/server/index.js', cwd: ROOT },
      { pid: 506, ppid: 507, command: 'bash -c npm run start', cwd: ROOT },
      { pid: 507, ppid: 1, command: 'node dist/server/index.js', cwd: ROOT },
    ], [505]);
    const baseExec = s.ctx.exec;
    s.ctx.exec = (cmd, args) => cmd === 'launchctl' && args[0] === 'list'
      ? { status: 0, stdout: '507 0 com.habblaud.outer\n', stderr: '' }
      : baseExec(cmd, args);
    const control = { pid: 505, parentPid: 506, port: 4748, root: ROOT, token: 'b'.repeat(64) };
    expect(stopManagedService(control, s.ctx)).toBe('not-managed');
  });

  it('não confunde o Terminal que iniciou npm start com um LaunchAgent do Habblaud', () => {
    const s = context([
      { pid: 701, ppid: 702, command: 'node dist/server/index.js', cwd: ROOT },
      { pid: 702, ppid: 703, command: 'npm start', cwd: ROOT },
      { pid: 703, ppid: 704, command: '-zsh', cwd: ROOT },
      { pid: 704, ppid: 1, command: '/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal', cwd: ROOT },
    ], [701]);
    let printedJob = false;
    const baseExec = s.ctx.exec;
    s.ctx.exec = (cmd, args) => cmd === 'launchctl' && args[0] === 'list'
      ? { status: 0, stdout: '704 0 application.com.apple.Terminal.123\n', stderr: '' }
      : cmd === 'launchctl' && args[0] === 'print'
        ? (printedJob = true, { status: 0, stdout: `program = Terminal.app\nworking directory = ${ROOT}\n`, stderr: '' })
        : baseExec(cmd, args);
    const control = { pid: 701, parentPid: 702, port: 4848, root: ROOT, token: 'd'.repeat(64) };
    expect(stopManagedService(control, s.ctx)).toBe('not-managed');
    expect(printedJob).toBe(false);
  });
});

describe('server-stop.ts: serviço Linux supervisionado', () => {
  it('para a unit systemd quando PID, pasta e executável correspondem', () => {
    const s = context([{ pid: 601, ppid: 1, command: 'node dist/server/index.js', cwd: ROOT }], [601], { platform: 'linux' });
    const calls: string[][] = [];
    const baseExec = s.ctx.exec;
    s.ctx.exec = (cmd, args) => {
      if (cmd === 'systemctl' && args.includes('show')) {
        return { status: 0, stdout: `MainPID=601\nExecStart={ path=/usr/bin/node ; argv[]=/usr/bin/node ${ROOT}/dist/server/index.js ; }\nWorkingDirectory=${ROOT}\n`, stderr: '' };
      }
      if (cmd === 'systemctl' && args.includes('stop')) {
        calls.push(args);
        return { status: 0, stdout: '', stderr: '' };
      }
      return baseExec(cmd, args);
    };
    const control = { pid: 601, parentPid: 1, port: 4747, root: ROOT, token: 'c'.repeat(64) };
    expect(stopManagedService(control, s.ctx)).toBe('stopped');
    expect(calls).toEqual([['--user', 'stop', 'habblaud.service']]);
  });
});
