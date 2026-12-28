// Credencial privada para o pedido local de encerramento do servidor.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface StopControlRecord {
  pid: number;
  parentPid: number;
  port: number;
  root: string;
  token: string;
}

export function stopControlPath(dataDir: string, port: number): string {
  return join(dataDir, `server-stop-${port}.json`);
}

export function createStopControl(dataDir: string, port: number, root: string, pid = process.pid, parentPid = process.ppid): StopControlRecord {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const record: StopControlRecord = { pid, parentPid, port, root: resolve(root), token: randomBytes(32).toString('hex') };
  const file = stopControlPath(dataDir, port);
  writeFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  if (process.platform !== 'win32') chmodSync(file, 0o600);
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
