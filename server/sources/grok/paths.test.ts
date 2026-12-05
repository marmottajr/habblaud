// Pastas de sessão do Grok Build: o nome é o cwd em percent-encoding, inclusive caminhos do Windows.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../../test/fixtures';
import { decodeCwdName, encodeCwd, encodeCwdDirname, findSessionDir, readCwdMarker } from './paths';

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups) c();
  cleanups = [];
});

describe('caminhos do Grok Build', () => {
  it('codifica e decodifica cwd do Unix, do Windows e UNC', () => {
    expect(encodeCwd('/tmp/a b')).toBe('%2Ftmp%2Fa%20b');
    expect(decodeCwdName(encodeCwd('/tmp/café'))).toBe('/tmp/café');
    const win = 'C:\\Users\\ana\\proj';
    expect(encodeCwd(win)).toBe('C%3A%5CUsers%5Cana%5Cproj');
    expect(decodeCwdName('C%3A%5CUsers%5Cana%5Cproj')).toBe(win);
    expect(decodeCwdName(encodeCwd('D:/Work/app'))).toBe('D:/Work/app');
    const unc = '\\\\server\\share\\proj';
    expect(decodeCwdName(encodeCwd(unc))).toBe(unc);
    expect(decodeCwdName('%ZZ')).toBeUndefined();
    expect(decodeCwdName('nao-e-absoluto')).toBeUndefined();
  });

  it('cwd longo demais não vira nome de pasta (o grok usa hash); a sessão é achada varrendo', () => {
    expect(encodeCwdDirname(`C:\\${'a'.repeat(300)}`)).toBeUndefined();
    const tmp = tempDir();
    cleanups.push(tmp.cleanup);
    const cwd = 'C:\\Users\\ana\\um\\caminho\\bem\\longo';
    const direct = join(tmp.dir, 'sessions', encodeCwd(cwd), 's1');
    mkdirSync(direct, { recursive: true });
    writeFileSync(join(direct, 'summary.json'), '{}');
    expect(findSessionDir(tmp.dir, 's1', cwd)).toBe(direct);
    // A forma com hash: o nome da pasta não é o cwd, e o .cwd é que guarda o caminho.
    const hashed = join(tmp.dir, 'sessions', 'proj-abcdef0123456789');
    mkdirSync(join(hashed, 's2'), { recursive: true });
    writeFileSync(join(hashed, 's2', 'summary.json'), '{}');
    writeFileSync(join(hashed, '.cwd'), 'C:\\Users\\ana\\hash\n');
    expect(findSessionDir(tmp.dir, 's2', `C:\\${'b'.repeat(300)}`)).toBe(join(hashed, 's2'));
    expect(readCwdMarker(hashed)).toBe('C:\\Users\\ana\\hash');
    expect(findSessionDir(tmp.dir, '../s1', cwd)).toBeUndefined();
    expect(findSessionDir(tmp.dir, 's1/x', cwd)).toBeUndefined();
  });
});
