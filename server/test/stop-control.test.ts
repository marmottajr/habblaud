// A credencial do encerramento local só vale para o token e a porta da instância correspondente.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createStopControl, matchesStopToken, readStopControl, removeStopControl } from '../stop-control';
import { tempDir } from './fixtures';

let tmp: ReturnType<typeof tempDir>;
beforeEach(() => { tmp = tempDir('habblaud-stop-'); });
afterEach(() => tmp.cleanup());

describe('stop-control', () => {
  it('grava, lê e remove a credencial da porta sem remover uma credencial substituta', () => {
    const record = createStopControl(tmp.dir, 4747, '/repo/habblaud', 101, 100);
    expect(record).toMatchObject({ port: 4747, root: resolve('/repo/habblaud'), pid: 101, parentPid: 100 });
    expect(readStopControl(tmp.dir, 4747)).toEqual(record);
    expect(matchesStopToken(record.token, record.token)).toBe(true);
    expect(matchesStopToken(record.token, 'f'.repeat(64))).toBe(false);

    createStopControl(tmp.dir, 4747, '/repo/habblaud', 202, 200);
    removeStopControl(tmp.dir, 4747, record.token);
    expect(readStopControl(tmp.dir, 4747)?.pid).toBe(202);
    removeStopControl(tmp.dir, 4747, 'f'.repeat(64));
    expect(existsSync(`${tmp.dir}/server-stop-4747.json`)).toBe(true);
  });

  it('ignora arquivo ausente ou inválido', () => {
    expect(readStopControl(tmp.dir, 4747)).toBeUndefined();
  });
});
