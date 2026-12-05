// Contas do Grok Build: descoberta das pastas, letra (alias ou derivada) e o que não é lido.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseToolAliases } from '../../accounts/detect';
import { tempDir } from '../../test/fixtures';
import { detectGrokAccounts, discoverGrokDirs, isGrokHome } from './accounts';

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups) c();
  cleanups = [];
});

function home() {
  const tmp = tempDir();
  cleanups.push(tmp.cleanup);
  const grok = (name: string, marker: 'sessions' | 'config' | 'none' = 'sessions') => {
    const dir = join(tmp.dir, name);
    mkdirSync(dir, { recursive: true });
    if (marker === 'sessions') mkdirSync(join(dir, 'sessions'));
    if (marker === 'config') writeFileSync(join(dir, 'config.toml'), 'api_key = "sk-nao-abrir"\n');
    return dir;
  };
  return { dir: tmp.dir, grok };
}

describe('contas do Grok Build', () => {
  it('descoberta: ~/.grok* com cara de grok, GROK_HOME e HABBLAUD_GROK_DIRS; config.toml não precisa ser lido', () => {
    const h = home();
    const main = h.grok('.grok');
    const work = h.grok('.grok-trabalho', 'config');
    h.grok('.grok-vazia', 'none');
    mkdirSync(join(h.dir, '.claude', 'projects'), { recursive: true });
    expect(isGrokHome(work)).toBe(true);
    expect(isGrokHome(join(h.dir, '.grok-vazia'))).toBe(false);
    expect(discoverGrokDirs({}, h.dir)).toEqual([main, work]);
    const other = h.grok('outra');
    expect(discoverGrokDirs({ GROK_HOME: other }, h.dir)).toEqual([other, main, work]);
    expect(discoverGrokDirs({ HABBLAUD_GROK_DIRS: `~/.grok-vazia, ${other}, /nao/existe` }, h.dir)).toEqual([join(h.dir, '.grok-vazia'), other]);
  });

  it('letra pelo alias (GROK_HOME, grok e grok.exe); sem alias, uma letra livre', () => {
    const h = home();
    const main = h.grok('.grok');
    const work = h.grok('.grok-trabalho');
    writeFileSync(join(h.dir, '.zshrc'), [`alias g='GROK_HOME=${work.replaceAll('\\', '/')} grok'`, "alias c='claude'", "alias no='grok-build'"].join('\n'));
    expect(parseToolAliases("alias g='grok'\nalias no='grok-build'\nalias gw='C:\\\\Users\\\\ana\\\\.grok\\\\grok.exe'", h.dir, 'grok').map((a) => a.name)).toEqual(['g', 'gw']);
    const win = parseToolAliases('alias gw="GROK_HOME=C:\\\\Users\\\\ana\\\\.grok grok.exe"', h.dir, 'grok');
    expect(win).toHaveLength(1);
    expect(win[0]?.configDir).toMatch(/Users/);
    expect(win[0]?.configDir).toMatch(/\.grok/);
    // O mesmo caminho, montado com o path do Windows, continua um caminho absoluto de drive.
    expect(win32.join('C:\\Users\\ana', '.grok')).toBe('C:\\Users\\ana\\.grok');
    const accs = detectGrokAccounts([main, work], { home: h.dir, env: {}, taken: { shorts: ['C'] } });
    expect(accs.map((a) => [a.id, a.provider, a.short, a.name])).toEqual([
      ['.grok', 'grok', 'K', 'Grok K'],
      ['.grok-trabalho', 'grok', 'G', 'Grok G'],
    ]);
    expect(detectGrokAccounts([main], { home: h.dir, env: {} })[0]).toMatchObject({ short: 'G', name: 'Grok' });
  });

  it('HABBLAUD_ACCOUNTS com provider grok casa a pasta e não vira conta do Claude Code', () => {
    const h = home();
    const mounted = h.grok('.grok');
    const env = {
      HABBLAUD_ACCOUNTS: JSON.stringify([{ id: '.grok', provider: 'grok', configDir: 'C:\\Users\\ana\\.grok', mountDir: mounted, short: 'Q', name: 'Grok trabalho', color: '#222222' }]),
    };
    expect(detectGrokAccounts([mounted], { home: '/nao/existe', env })).toEqual([
      { id: '.grok', provider: 'grok', configDir: 'C:\\Users\\ana\\.grok', short: 'Q', name: 'Grok trabalho', color: '#222222' },
    ]);
  });
});
