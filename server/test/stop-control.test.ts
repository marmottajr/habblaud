// A credencial do encerramento local só vale para o token e a porta da instância correspondente.
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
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

  it('substitui um link simbólico sem gravar no destino', () => {
    const target = join(tmp.dir, 'outside.json');
    const controlPath = join(tmp.dir, 'server-stop-4747.json');
    writeFileSync(target, 'conteúdo externo');
    symlinkSync(target, controlPath);

    const record = createStopControl(tmp.dir, 4747, '/repo/habblaud', 303, 302);

    expect(readFileSync(target, 'utf8')).toBe('conteúdo externo');
    expect(readStopControl(tmp.dir, 4747)).toEqual(record);
  });

  it('grava o endereço de bind para o pedido local de parada', () => {
    const record = createStopControl(tmp.dir, 4747, '/repo/habblaud', 404, 403, '::1');
    expect(readStopControl(tmp.dir, 4747)?.host).toBe('::1');
    expect(record.host).toBe('::1');
  });
});
