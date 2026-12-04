import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import type { ProcInfo } from '../pty/procinfo';
import { compareVersions, parseRegistryEntry, registryStatus, RegistryReader } from './registry';

const entry = (pid: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ pid, sessionId: `s-${pid}`, cwd: '/projetos/app', startedAt: 1, kind: 'interactive', status: 'idle', ...extra });

describe('registro de sessões', () => {
  let tmp: ReturnType<typeof tempDir>;
  let sessions: string;
  beforeEach(() => {
    tmp = tempDir();
    sessions = join(tmp.dir, 'sessions');
    mkdirSync(sessions);
  });
  afterEach(() => tmp.cleanup());

  it('mapeia busy/idle/waiting/shell', () => {
    expect(registryStatus(parseRegistryEntry(entry(1, { status: 'busy' }))!)).toEqual({ status: 'working' });
    expect(registryStatus(parseRegistryEntry(entry(1, { status: 'idle' }))!)).toEqual({ status: 'idle' });
    // Ocioso com shell em segundo plano rodando (Claude Code 2.1.292+).
    expect(registryStatus(parseRegistryEntry(entry(1, { status: 'shell' }))!)).toEqual({ status: 'shell' });
    expect(registryStatus(parseRegistryEntry(entry(1, { status: 'waiting', waitingFor: 'input needed' }))!)).toEqual({
      status: 'waiting',
      waitingFor: 'responder uma pergunta',
    });
    expect(registryStatus(parseRegistryEntry(entry(1, { status: 'waiting', waitingFor: 'Allow Bash(rm -rf x)?' }))!)).toEqual({
      status: 'waiting',
      waitingFor: 'aprovar uma permissão',
    });
    expect(registryStatus(parseRegistryEntry(entry(1, { status: undefined }))!)).toEqual({});
  });

  it('compara versões do Claude Code', () => {
    expect(compareVersions('2.1.292', '2.1.292')).toBe(0);
    expect(compareVersions('2.1.300', '2.1.292')).toBeGreaterThan(0);
    expect(compareVersions('2.1.29', '2.1.292')).toBeLessThan(0);
    expect(compareVersions('2.2.0-beta', '2.1.999')).toBeGreaterThan(0);
  });

  it('rejeita registros sem os campos essenciais', () => {
    expect(parseRegistryEntry('{"pid":1}')).toBeUndefined();
    expect(parseRegistryEntry('não é json')).toBeUndefined();
    expect(parseRegistryEntry(entry(7, { agent: 'frinus' }))).toMatchObject({ pid: 7, sessionId: 's-7', agent: 'frinus' });
  });

  it('lista sessões vivas, ignora .key e confere o PID fora do Docker', () => {
    writeFileSync(join(sessions, '10.json'), entry(10));
    writeFileSync(join(sessions, '11.json'), entry(11));
    writeFileSync(join(sessions, '10.abcdef.key'), 'segredo');
    const alive = new Set([10]);
    const reader = new RegistryReader(tmp.dir, { checkPid: true, isAlive: (pid) => alive.has(pid) });
    expect(reader.poll().entries.map((e) => e.pid)).toEqual([10]);
    const docker = new RegistryReader(tmp.dir, { checkPid: false });
    expect(docker.poll().entries.map((e) => e.pid).sort()).toEqual([10, 11]);
  });

  it('ignora registro que sobrou com o PID reaproveitado por outro processo', async () => {
    writeFileSync(join(sessions, '30.json'), entry(30, { procStart: '111' }));
    writeFileSync(join(sessions, '31.json'), entry(31, { procStart: '222' }));
    const alive = new Set([30, 31]);
    const procs: Record<number, ProcInfo> = {
      30: { startMs: 0, name: 'claude', fileTime: '111' },
      31: { startMs: 0, name: 'svchost', fileTime: '999' },
    };
    const reader = new RegistryReader(tmp.dir, { checkPid: true, isAlive: (pid) => alive.has(pid), readProc: async (pid) => procs[pid] });
    expect(reader.poll().entries.map((e) => e.pid).sort()).toEqual([30, 31]); // até a conferência responder
    await Promise.resolve();
    expect(reader.poll().entries.map((e) => e.pid)).toEqual([30]);
    // Morreu e o PID voltou com outro processo: o registro não volta.
    alive.delete(30);
    expect(reader.poll().entries).toEqual([]);
    alive.add(30);
    expect(reader.poll().entries).toEqual([]);
  });

  it('sessão do Windows vista pelo WSL: o PID é conferido na lista do Windows, não no Linux', () => {
    writeFileSync(join(sessions, '30.json'), entry(30, { pidDomain: 'win32:arthur' }));
    writeFileSync(join(sessions, '31.json'), entry(31, { pidDomain: 'win32:arthur' }));
    writeFileSync(join(sessions, '32.json'), entry(32, { pidDomain: 'linux:abc:pid:[1]' }));
    const windows = new Set([30]);
    // O cenário é o Habblaud no WSL (linux) olhando o PID do Windows. No runner Windows esse PID é local, então o teste declara a plataforma.
    const reader = new RegistryReader(tmp.dir, { checkPid: true, platform: 'linux', isAlive: (pid) => pid === 32, isWindowsAlive: (pid) => windows.has(pid) });
    expect(reader.poll().entries.map((e) => e.pid).sort()).toEqual([30, 32]);
  });

  it('JSON inválido (gravação em andamento) mantém a última versão boa', () => {
    const file = join(sessions, '20.json');
    writeFileSync(file, entry(20, { status: 'busy' }));
    const reader = new RegistryReader(tmp.dir, { checkPid: false });
    expect(reader.poll().entries[0].status).toBe('busy');
    writeFileSync(file, '{"pid":20,"sessionId":"s-20","cw');
    expect(reader.poll().entries[0].status).toBe('busy');
    writeFileSync(file, entry(20, { status: 'idle', extra: 'x' }));
    expect(reader.poll().entries[0].status).toBe('idle');
    rmSync(file);
    expect(reader.poll().entries).toEqual([]);
  });

  it('regravado no mesmo tique do relógio e com o mesmo tamanho ("busy" -> "idle"): lê a versão nova', () => {
    const file = join(sessions, '30.json');
    // O Windows só avança o mtime a cada ~16 ms: as duas gravações ficam com o mesmo mtime e o mesmo tamanho.
    const tick = new Date(Math.floor(Date.now() / 1000) * 1000);
    writeFileSync(file, entry(30, { status: 'busy' }));
    utimesSync(file, tick, tick);
    const reader = new RegistryReader(tmp.dir, { checkPid: false });
    expect(reader.poll().entries[0].status).toBe('busy');
    writeFileSync(file, entry(30, { status: 'idle' }));
    utimesSync(file, tick, tick);
    expect(reader.poll().entries[0].status).toBe('idle');
  });

  it('pasta sessions/ ausente é reportada como fonte com problema', () => {
    const reader = new RegistryReader(join(tmp.dir, 'nada'), { checkPid: false });
    expect(reader.poll()).toMatchObject({ ok: false, entries: [] });
  });
});
