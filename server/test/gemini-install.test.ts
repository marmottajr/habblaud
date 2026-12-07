import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { CLI_EVENTS, HOOK_SCRIPT, planCliInstall, planCliUninstall, run } from '../../scripts/gemini-install';

const dirs: string[] = [];
function tempDir(): string { const dir = mkdtempSync(join(tmpdir(), 'habblaud-gemini-inst-')); dirs.push(dir); return dir; }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it('adds Gemini CLI handlers without removing third-party hooks and uninstalls only its own', () => {
  const command = 'node "/app/mod/habblaud-gemini/hook.mjs"';
  const initial = { theme: 'dark', hooks: { BeforeTool: [{ matcher: 'write_file', hooks: [{ type: 'command', command: './lint.sh' }] }] } };
  const plan = planCliInstall(initial, command);
  expect(plan.action).toBe('install');
  if (plan.action !== 'install') return;
  expect((plan.file.hooks as typeof initial.hooks).BeforeTool[0]).toEqual(initial.hooks.BeforeTool[0]);
  for (const event of CLI_EVENTS) expect((plan.file.hooks as Record<string, unknown[]>)[event]?.length).toBeGreaterThan(0);
  expect(planCliInstall(plan.file, command).action).toBe('none');
  const undo = planCliUninstall(plan.file);
  expect(undo.action).toBe('uninstall');
  if (undo.action === 'uninstall') expect(undo.file).toEqual(initial);
});

it('installs, backs up, reports and uninstalls Gemini CLI hooks on a synthetic account', async () => {
  const home = tempDir();
  const geminiDir = join(home, '.gemini');
  mkdirSync(geminiDir);
  const settings = join(geminiDir, 'settings.json');
  writeFileSync(settings, JSON.stringify({ model: 'gemini-2.5-pro' }));
  const context = {
    env: { HABBLAUD_GEMINI_DIRS: geminiDir }, home, hookPath: HOOK_SCRIPT,
    now: new Date('2026-12-04T12:00:00Z'), out: () => {}, health: async () => ({ geminiEvents: true }),
  };
  expect(await run({ command: 'install', dryRun: false, port: 4747 }, context)).toBe(0);
  expect(readdirSync(geminiDir).some((name) => name.startsWith('settings.json.habblaud-backup-'))).toBe(true);
  expect(existsSync(join(home, '.habblaud', 'gemini-hook.json'))).toBe(true);
  expect(await run({ command: 'status', dryRun: false, port: 4747 }, context)).toBe(0);
  expect(await run({ command: 'uninstall', dryRun: false, port: 4747 }, context)).toBe(0);
  expect(JSON.parse(readFileSync(settings, 'utf8'))).toEqual({ model: 'gemini-2.5-pro' });
});

it('hook exits with JSON output when Habblaud is offline', () => {
  const home = tempDir();
  const result = spawnSync(process.execPath, [HOOK_SCRIPT], {
    input: JSON.stringify({ hook_event_name: 'BeforeTool', session_id: 'session-1', cwd: '/tmp/example' }),
    encoding: 'utf8', env: { ...process.env, HOME: home, HABBLAUD_PORT: '1' }, timeout: 5_000,
  });
  expect(result.status).toBe(0);
  expect(result.stdout.trim()).toBe('{}');
});
