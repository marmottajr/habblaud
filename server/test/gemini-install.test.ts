import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ANTIGRAVITY_HOOK_KEY,
  CLI_EVENTS,
  HOOK_SCRIPT,
  antigravityInstallState,
  cliInstallState,
  discoverGeminiHomes,
  planAntigravityInstall,
  planAntigravityUninstall,
  planCliInstall,
  planCliUninstall,
  run,
} from '../../scripts/gemini-install';

const dirs: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'habblaud-gemini-inst-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('gemini-install.ts (funções puras)', () => {
  const cmd = 'node "/app/mod/habblaud-gemini/hook.mjs"';

  it('planCliInstall acrescenta sem apagar hooks de terceiros e planCliUninstall remove só o Habblaud', () => {
    const initial = {
      theme: 'dark',
      hooks: {
        BeforeTool: [{ matcher: 'write_file', hooks: [{ name: 'meu-linter', type: 'command', command: './lint.sh' }] }],
        CustomEvent: [{ hooks: [{ name: 'outro', type: 'command', command: './outro.sh' }] }],
      },
    };
    const inst = planCliInstall(initial, cmd);
    expect(inst.action).toBe('install');
    if (inst.action !== 'install') return;

    // Preserva outras configurações e hooks alheios
    expect(inst.file.theme).toBe('dark');
    const hooks = inst.file.hooks as Record<string, Array<{ hooks: Array<{ command: string }> }>>;
    expect(hooks.CustomEvent).toEqual(initial.hooks.CustomEvent);
    expect(hooks.BeforeTool).toHaveLength(2);
    expect(hooks.BeforeTool[0].hooks[0].command).toBe('./lint.sh');
    for (const ev of CLI_EVENTS) expect(hooks[ev]?.length).toBeGreaterThan(0);

    // Idempotente
    expect(planCliInstall(inst.file, cmd).action).toBe('none');
    expect(cliInstallState(inst.file, cmd).ok).toHaveLength(CLI_EVENTS.length);

    // Uninstall remove só o Habblaud
    const un = planCliUninstall(inst.file);
    expect(un.action).toBe('uninstall');
    if (un.action !== 'uninstall') return;
    expect(un.file).toEqual(initial);
  });

  it('planAntigravityInstall e planAntigravityUninstall preservam hooks de terceiros em config/hooks.json', () => {
    const initial = {
      'lint-checker': { PostToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: './lint.sh' }] }] },
    };
    const inst = planAntigravityInstall(initial, cmd);
    expect(inst.action).toBe('install');
    if (inst.action !== 'install') return;
    expect(inst.file['lint-checker']).toEqual(initial['lint-checker']);
    expect(inst.file[ANTIGRAVITY_HOOK_KEY]).toBeDefined();
    // Não mexe em PreToolUse (não interfere em permissões)
    expect((inst.file[ANTIGRAVITY_HOOK_KEY] as Record<string, unknown>).PreToolUse).toBeUndefined();
    expect(antigravityInstallState(inst.file, cmd)).toBe('ok');
    expect(planAntigravityInstall(inst.file, cmd).action).toBe('none');

    const un = planAntigravityUninstall(inst.file);
    expect(un.action).toBe('uninstall');
    if (un.action !== 'uninstall') return;
    expect(un.file).toEqual(initial);
  });
});

describe('gemini-install.ts (arquivos, HOME falso) e hook.mjs real', () => {
  it('cria config/hooks.json quando existe antigravity/ sem config/', async () => {
    const home = tempDir();
    const geminiDir = join(home, '.gemini');
    mkdirSync(join(geminiDir, 'antigravity'), { recursive: true });
    writeFileSync(join(geminiDir, 'settings.json'), '{}', 'utf8');
    const lines: string[] = [];
    const result = await run({ command: 'install', dryRun: false, port: 4747 }, {
      env: { HABBLAUD_GEMINI_DIRS: geminiDir }, home, now: new Date('2026-12-04T12:00:00Z'), hookPath: HOOK_SCRIPT,
      out: (line) => lines.push(line), health: async () => ({ geminiEvents: true }),
    });
    expect(result, lines.join('\n')).toBe(0);
    expect(JSON.parse(readFileSync(join(geminiDir, 'config', 'hooks.json'), 'utf8')).habblaud).toBeDefined();
  });
  it('install faz backup, preserva settings.json e config/hooks.json, status reporta e uninstall desfaz', async () => {
    const home = tempDir();
    const geminiDir = join(home, '.gemini');
    mkdirSync(join(geminiDir, 'antigravity', 'brain'), { recursive: true });
    mkdirSync(join(geminiDir, 'config'), { recursive: true });
    writeFileSync(join(geminiDir, 'settings.json'), JSON.stringify({ model: 'gemini-2.5-pro' }, null, 2), 'utf8');
    writeFileSync(join(geminiDir, 'config', 'hooks.json'), JSON.stringify({ outro: { Stop: [] } }, null, 2), 'utf8');

    const lines: string[] = [];
    const ctx = {
      env: {},
      home,
      now: new Date('2026-12-04T12:00:00Z'),
      hookPath: HOOK_SCRIPT,
      out: (l: string) => lines.push(l),
      health: async () => ({ geminiEvents: true }),
    };

    expect(await run({ command: 'install', dryRun: false, port: 4747 }, ctx)).toBe(0);
    // Backups criados
    expect(readdirSync(geminiDir).some((f) => f.startsWith('settings.json.habblaud-backup-'))).toBe(true);
    expect(readdirSync(join(geminiDir, 'config')).some((f) => f.startsWith('hooks.json.habblaud-backup-'))).toBe(true);
    expect(existsSync(join(home, '.habblaud', 'gemini-hook.json'))).toBe(true);

    // Status
    lines.length = 0;
    expect(await run({ command: 'status', dryRun: false, port: 4747 }, ctx)).toBe(0);
    expect(lines.some((l) => l.includes('recebendo os eventos do Gemini'))).toBe(true);

    // Uninstall preserva conteúdo original
    expect(await run({ command: 'uninstall', dryRun: false, port: 4747 }, ctx)).toBe(0);
    expect(JSON.parse(readFileSync(join(geminiDir, 'settings.json'), 'utf8'))).toEqual({ model: 'gemini-2.5-pro' });
    expect(JSON.parse(readFileSync(join(geminiDir, 'config', 'hooks.json'), 'utf8'))).toEqual({ outro: { Stop: [] } });
  });

  it('hook Gemini CLI BeforeTool imprime "{}" e sai com 0 quando Habblaud está fora do ar', () => {
    const home = tempDir();
    const payload = JSON.stringify({
      hook_event_name: 'BeforeTool',
      session_id: 'test-session-1',
      cwd: '/tmp/proj',
      tool_name: 'read_file',
    });
    const res = spawnSync(process.execPath, [HOOK_SCRIPT], {
      input: payload,
      encoding: 'utf8',
      env: { ...process.env, HOME: home, HABBLAUD_PORT: '1' },
      timeout: 5_000,
    });
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toBe('{}');
  });

  it.each(['PreInvocation', 'Stop'])('hook Antigravity %s imprime "{}" e sai com 0 quando Habblaud está fora do ar', (hookEventName) => {
    const home = tempDir();
    const payload = JSON.stringify({
      hookEventName,
      conversationId: '11111111-2222-3333-4444-555555555555',
      cwd: '/tmp/proj',
      toolName: 'read_file',
    });
    const res = spawnSync(process.execPath, [HOOK_SCRIPT], {
      input: payload,
      encoding: 'utf8',
      env: { ...process.env, HOME: home, HABBLAUD_PORT: '1' },
      timeout: 5_000,
    });
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toBe('{}');
  });

  it('discoverGeminiHomes ignora contas isoladas do T3 Antigravity (~/.t3/userdata/providers/antigravity/<hash>)', () => {
    const home = tempDir();
    const geminiDir = join(home, '.gemini');
    mkdirSync(join(geminiDir, 'antigravity', 'brain'), { recursive: true });
    const inst = 'antigravity_example-account-a';
    const hash = createHash('sha256').update(inst).digest('hex');
    const t3AccountDir = join(home, '.t3', 'userdata', 'providers', 'antigravity', hash);
    const logs = join(t3AccountDir, 'antigravity-acp', 'brain', '11111111-1111-4111-8111-111111111111', '.system_generated', 'logs');
    mkdirSync(logs, { recursive: true });
    writeFileSync(join(logs, 'transcript.jsonl'), '{"type":"USER_INPUT","content":"oi"}\n', 'utf8');
    writeFileSync(
      join(home, '.t3', 'userdata', 'settings.json'),
      JSON.stringify({ providerInstances: { [inst]: { driver: 'antigravity', enabled: true, displayName: 'example-account-a' } } }),
      'utf8',
    );
    expect(discoverGeminiHomes({}, home)).toEqual({ dirs: [geminiDir], refused: [] });
  });
});
