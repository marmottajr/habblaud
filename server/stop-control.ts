// Credencial privada para o pedido local de encerramento do servidor.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, fchmodSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface StopControlRecord {
  pid: number;
  parentPid: number;
  port: number;
  root: string;
  /** Endereço HTTP local usado pelo servidor; ausente em arquivos de controle antigos. */
  host?: string;
  token: string;
}

export function stopControlPath(dataDir: string, port: number): string {
  return join(dataDir, `server-stop-${port}.json`);
}

export function createStopControl(dataDir: string, port: number, root: string, pid = process.pid, parentPid = process.ppid, host = '127.0.0.1'): StopControlRecord {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const record: StopControlRecord = { pid, parentPid, port, root: resolve(root), host, token: randomBytes(32).toString('hex') };
  const file = stopControlPath(dataDir, port);
  const temporary = `${file}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
  let fd: number | undefined;
  try {
    fd = openSync(temporary, 'wx', 0o600);
    if (process.platform !== 'win32') fchmodSync(fd, 0o600);
    writeFileSync(fd, `${JSON.stringify(record)}\n`);
    const completedFd = fd;
    fd = undefined;
    closeSync(completedFd);
    renameSync(temporary, file);
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    try { unlinkSync(temporary); } catch (cleanupError) {
      if ((cleanupError as NodeJS.ErrnoException).code !== 'ENOENT') throw cleanupError;
    }
    throw error;
  }
  return record;
}

export function readStopControl(dataDir: string, port: number): StopControlRecord | undefined {
  let raw: string;
  try {
    raw = readFileSync(stopControlPath(dataDir, port), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  try {
    const value = JSON.parse(raw) as Partial<StopControlRecord>;
    if (
      value.port !== port ||
      !Number.isInteger(value.pid) ||
      !Number.isInteger(value.parentPid) ||
      typeof value.root !== 'string' ||
      (value.host !== undefined && (typeof value.host !== 'string' || !value.host || /[\s/\\?#@]/.test(value.host))) ||
      typeof value.token !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.token)
    ) return undefined;
    return value as StopControlRecord;
  } catch {
    return undefined;
  }
}

export function matchesStopToken(expected: string, supplied: string | undefined): boolean {
  if (!supplied) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(supplied, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function removeStopControl(dataDir: string, port: number, token: string): void {
  const current = readStopControl(dataDir, port);
  if (current?.token !== token) return;
  unlinkSync(stopControlPath(dataDir, port));
}
