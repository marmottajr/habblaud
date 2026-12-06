import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  detectGeminiAccounts,
  discoverGeminiDirs,
  GEMINI_COLOR,
  hasRecentGeminiSession,
  isGeminiHome,
  isT3AntigravityDir,
  readT3ProviderInstances,
  t3InstanceForDir,
  t3InstanceIdForDir,
} from './accounts';

const dirs: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'habblaud-gemini-acc-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('contas do Gemini (Gemini CLI e Antigravity)', () => {
  it('isGeminiHome reconhece layouts do Antigravity e Gemini CLI, sem confundir com Claude ou Codex', () => {
    const root = tempDir();

    const agy = join(root, 'agy');
    mkdirSync(join(agy, 'antigravity', 'brain'), { recursive: true });
    expect(isGeminiHome(agy)).toBe(true);

    const agyDirect = join(root, 'agy-acp');
    mkdirSync(join(agyDirect, 'brain'), { recursive: true });
    expect(isGeminiHome(agyDirect)).toBe(true);

    const cli = join(root, 'cli');
    mkdirSync(join(cli, 'tmp', 'abc123', 'chats'), { recursive: true });
    expect(isGeminiHome(cli)).toBe(true);

    const empty = join(root, 'empty');
    mkdirSync(empty, { recursive: true });
    expect(isGeminiHome(empty)).toBe(false);

    const claude = join(root, 'claude');
    mkdirSync(join(claude, 'projects'), { recursive: true });
    mkdirSync(join(claude, 'tmp', 'x', 'chats'), { recursive: true });
    expect(isGeminiHome(claude)).toBe(false);

    const codex = join(root, 'codex');
    mkdirSync(join(codex, 'thread-writer-locks'), { recursive: true });
    expect(isGeminiHome(codex)).toBe(false);
  });

  it('discoverGeminiDirs detecta ~/.gemini*, GEMINI_CLI_HOME e respeita HABBLAUD_GEMINI_DIRS', () => {
    const home = tempDir();
    const def = join(home, '.gemini');
    const work = join(home, '.gemini-work');
    const unrelated = join(home, '.gemini-empty');
    const custom = join(home, 'custom-acp');
    mkdirSync(join(def, 'antigravity', 'brain'), { recursive: true });
    mkdirSync(join(work, 'tmp', 'proj1', 'chats'), { recursive: true });
    mkdirSync(unrelated, { recursive: true });
    mkdirSync(custom, { recursive: true });

    expect(discoverGeminiDirs({}, home)).toEqual([def, work]);

    // Override substitui tudo e aceita pasta existente mesmo ainda vazia
    expect(discoverGeminiDirs({ HABBLAUD_GEMINI_DIRS: `${custom}, ${join(home, 'nao-existe')}` }, home)).toEqual([custom]);

    // GEMINI_CLI_HOME vira a pasta padrão (primeiro na ordem)
    expect(discoverGeminiDirs({ GEMINI_CLI_HOME: work }, home)).toEqual([work, def]);
  });

  it('detectGeminiAccounts atribui letra/cor sem colidir com Claude/Codex, lê alias e aceita HABBLAUD_ACCOUNTS', () => {
    const home = tempDir();
    const def = join(home, '.gemini');
    const work = join(home, '.gemini-work');
    mkdirSync(join(def, 'antigravity', 'brain'), { recursive: true });
    mkdirSync(join(work, 'tmp', 'p', 'chats'), { recursive: true });
    writeFileSync(join(home, '.zshrc'), `alias gm='GEMINI_CLI_HOME="${work}" gemini'\n`, 'utf8');

    const accs = detectGeminiAccounts([def, work], {
      home,
      env: {},
      taken: { shorts: ['C', 'G'], colors: ['#f08a3c'] },
    });
    expect(accs).toHaveLength(2);
    expect(accs[0]).toMatchObject({ id: '.gemini', provider: 'gemini', short: 'M', name: 'Gemini M' });
    expect(accs[0].color).not.toBe('#f08a3c');
    expect(accs[1]).toMatchObject({ id: '.gemini-work', provider: 'gemini', short: 'GM', name: 'Gemini GM' });

    const single = detectGeminiAccounts([def], { home, env: {} });
    expect(single[0]).toMatchObject({ id: '.gemini', provider: 'gemini', short: 'G', name: 'Gemini' });

    // Override vindo do host (Docker)
    const mounted = join(home, 'mounted', '.gemini');
    mkdirSync(mounted, { recursive: true });
    const withOverride = detectGeminiAccounts([mounted], {
      home,
      env: {
        HABBLAUD_ACCOUNTS: JSON.stringify([
          { id: '.gemini', provider: 'gemini', configDir: '/host/.gemini', mountDir: mounted, short: 'G', name: 'Gemini Host', color: '#5cc97b' },
        ]),
      },
    });
    expect(withOverride[0]).toMatchObject({
      id: '.gemini',
      provider: 'gemini',
      configDir: '/host/.gemini',
      short: 'G',
      name: 'Gemini Host',
      color: '#5cc97b',
    });
  });

  it('descobre contas do T3 Antigravity só via settings.json (providerInstances: driver=antigravity, enabled=true) e filtra 24h', () => {
    const home = tempDir();
    const def = join(home, '.gemini');
    mkdirSync(join(def, 'antigravity', 'brain'), { recursive: true });

    const idActive1 = 'antigravity_example-account-a';
    const idActive2 = 'antigravity_example-account-b';
    const idInactive24h = 'antigravity_inativa';
    const idDisabled = 'antigravity_desligada';
    const idOtherDriver = 'codex';
    const idStaleCache = 'antigravity_cache_velho';

    const makeBrain = (id: string, mtimeMs?: number) => {
      const h = createHash('sha256').update(id).digest('hex');
      const d = join(home, '.t3', 'userdata', 'providers', 'antigravity', h);
      const logs = join(d, 'antigravity-acp', 'brain', '11111111-1111-4111-8111-111111111111', '.system_generated', 'logs');
      mkdirSync(logs, { recursive: true });
      if (mtimeMs !== undefined) {
        const f = join(logs, 'transcript.jsonl');
        writeFileSync(f, '{"type":"USER_INPUT","content":"oi"}\n', 'utf8');
        const sec = mtimeMs / 1000;
        utimesSync(f, sec, sec);
      }
      return d;
    };

    const now = Date.now();
    const d1 = makeBrain(idActive1, now - 5 * 60_000);
    const d2 = makeBrain(idActive2, now - 2 * 3600_000);
    const dOld = makeBrain(idInactive24h, now - 30 * 3600_000);
    makeBrain(idDisabled, now - 60_000);
    makeBrain(idStaleCache, now - 60_000);

    // Cache antigo NÃO deve ser usado para detectar contas
    mkdirSync(join(home, '.t3', 'caches'), { recursive: true });
    writeFileSync(join(home, '.t3', 'caches', `${idStaleCache}.json`), 'NOT_READ', 'utf8');

    // Fonte de verdade: .t3/userdata/settings.json -> providerInstances
    mkdirSync(join(home, '.t3', 'userdata'), { recursive: true });
    writeFileSync(
      join(home, '.t3', 'userdata', 'settings.json'),
      JSON.stringify({
        unrelatedSecretLikeKey: 'never-read',
        providerInstances: {
          [idActive1]: { driver: 'antigravity', enabled: true, displayName: 'example-account-a' },
          [idActive2]: { driver: 'antigravity', enabled: true, displayName: 'example-account-b' },
          [idInactive24h]: { driver: 'antigravity', enabled: true, displayName: 'inativa' },
          [idDisabled]: { driver: 'antigravity', enabled: false, displayName: 'desligada' },
          [idOtherDriver]: { driver: 'codex', enabled: true, displayName: 'Codex' },
          claudeAgent: { driver: 'claudeAgent', enabled: true },
        },
      }),
      'utf8',
    );

    const instances = readT3ProviderInstances(join(home, '.t3'));
    expect(instances.map((i) => i.id)).toEqual([idActive1, idActive2, idInactive24h]);
    expect(instances.map((i) => i.id)).not.toContain(idDisabled);
    expect(instances.map((i) => i.id)).not.toContain(idOtherDriver);
    expect(instances.map((i) => i.id)).not.toContain(idStaleCache);

    expect(isGeminiHome(d1)).toBe(true);
    expect(isT3AntigravityDir(d1)).toBe(true);
    expect(t3InstanceIdForDir(d1)).toBe(idActive1);
    expect(t3InstanceForDir(d1)?.displayName).toBe('example-account-a');
    expect(hasRecentGeminiSession(d1, 24 * 3600_000, now)).toBe(true);
    expect(hasRecentGeminiSession(dOld, 24 * 3600_000, now)).toBe(false);

    // Auto-descoberta e cenário WSL (HABBLAUD_GEMINI_DIRS apontando para ~/.gemini): exclui desabilitadas, outros drivers, cache velho e >24h
    expect(discoverGeminiDirs({}, home, { now })).toEqual([def, d1, d2]);
    expect(discoverGeminiDirs({ HABBLAUD_GEMINI_DIRS: def }, home, { now })).toEqual([def, d1, d2]);
    expect(discoverGeminiDirs({ HABBLAUD_GEMINI_DIRS: def, HABBLAUD_T3_ANTIGRAVITY: '0' }, home, { now })).toEqual([def]);

    const accs = detectGeminiAccounts([def, d2, d1], {
      home,
      env: {},
      taken: { shorts: ['A', 'X'], colors: ['#f08a3c', '#4aa8e8'] },
    });
    expect(accs.map((a) => ({ id: a.id, name: a.name, short: a.short, color: a.color, provider: a.provider }))).toEqual([
      { id: '.gemini', name: 'Gemini', short: 'G', color: GEMINI_COLOR, provider: 'gemini' },
      { id: idActive2, name: 'Gemini · example-account-b', short: 'G', color: GEMINI_COLOR, provider: 'gemini' },
      { id: idActive1, name: 'Gemini · example-account-a', short: 'G', color: GEMINI_COLOR, provider: 'gemini' },
    ]);
  });
});
