import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, expect, it } from 'vitest';
import { AccountsService } from '../../accounts/service';
import { NameStore } from '../../model/names';
import { Office } from '../../model/office';
import { discoverGeminiDirs } from './accounts';
import { GeminiHistory } from './history';
import { readAntigravitySessionSummaries } from './files';
import { GeminiSource } from './source';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it('reads a real Antigravity transcript and accepts Stop without changing permissions', async () => {
  const home = mkdtempSync(join(tmpdir(), 'habblaud-antigravity-'));
  dirs.push(home);
  const geminiDir = join(home, '.gemini');
  const id = '11111111-2222-3333-4444-555555555555';
  const path = join(geminiDir, 'antigravity', 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
  mkdirSync(join(geminiDir, 'antigravity', 'brain', id, '.system_generated', 'logs'), { recursive: true });
  const now = Date.now();
  writeFileSync(path, [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', created_at: new Date(now - 5_000).toISOString(), content: 'Revise o projeto' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', created_at: new Date(now - 2_000).toISOString(), model: 'gemini-example', tool_calls: [{ name: 'read_file', args: { Path: '/workspace/example/src/a.ts' } }] }),
  ].join('\n') + '\n');
  utimesSync(path, new Date(now - 1_000), new Date(now - 1_000));
  expect(discoverGeminiDirs({ HOME: home }, home)).toEqual([geminiDir]);

  const accounts = new AccountsService({ dirs: [], home, env: {}, onChange: () => {}, now: () => now });
  const names = new NameStore(join(home, 'names.json'));
  const office = new Office({
    names, version: '1.0.7', startedAt: now, accounts: (s) => accounts.list(s),
    sources: () => source.sources(), accountName: (account) => accounts.find(account)?.detected.name, now: () => now,
  });
  const source = new GeminiSource({ accounts, office, dirs: [geminiDir], home, now: () => now, watch: false });
  source.start();
  const snap = office.commit().snapshot;
  expect(snap.agents).toHaveLength(1);
  expect(snap.agents[0]).toMatchObject({ provider: 'gemini', sessionId: id, title: 'Revise o projeto', model: 'gemini-example' });
  expect(source.transcriptPathOf(snap.agents[0].id)).toBe(path);
  expect(source.applyHookEvent('.gemini', { hookEventName: 'Stop', conversationId: id, transcriptPath: path })).toBe(true);
  expect(office.get(snap.agents[0].id)?.status).toBe('idle');
  const history = new GeminiHistory({ accounts: () => accounts.entriesOf('gemini'), openAgentOf: () => undefined, now: () => now });
  expect((await history.list())[0]).toMatchObject({ provider: 'gemini', sessionId: id });
  source.stop();
});

function tryLoadSqlite(): typeof import('node:sqlite') | undefined {
  try {
    return createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  } catch {
    return undefined;
  }
}
const sqlite = tryLoadSqlite();

it.skipIf(!sqlite)('reads only Antigravity session summary metadata from SQLite (Node >=22.13)', () => {
  const home = mkdtempSync(join(tmpdir(), 'habblaud-antigravity-db-'));
  dirs.push(home);
  const root = join(home, 'antigravity');
  mkdirSync(join(root, 'brain'), { recursive: true });
  const db = new sqlite!.DatabaseSync(join(root, 'conversation_summaries.db'));
  const id = '11111111-2222-3333-4444-555555555555';
  db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT, workspace_uris TEXT, title TEXT, last_modified_time TEXT)');
  db.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)').run(id, JSON.stringify(['/workspace/example']), 'Título seguro', new Date().toISOString());
  db.close();
  expect(readAntigravitySessionSummaries([home]).get(id)).toMatchObject({ cwd: '/workspace/example', title: 'Título seguro' });
});

it('degrades gracefully when conversation_summaries.db is unreadable or node:sqlite is unavailable', () => {
  const home = mkdtempSync(join(tmpdir(), 'habblaud-antigravity-nodb-'));
  dirs.push(home);
  const root = join(home, 'antigravity');
  mkdirSync(join(root, 'brain'), { recursive: true });
  writeFileSync(join(root, 'conversation_summaries.db'), 'not-a-sqlite-file', 'utf8');
  expect(readAntigravitySessionSummaries([home]).size).toBe(0);
});
