import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AccountsService } from '../../accounts/service';
import { NameStore } from '../../model/names';
import { Office } from '../../model/office';
import { discoverGeminiDirs } from './accounts';
import { GeminiHistory } from './history';
import { GeminiIndex, readGeminiHead } from './files';
import { GeminiSource } from './source';

const temps: string[] = [];
afterEach(() => { for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it('reads Gemini CLI JSONL sessions and history without opening account settings or credentials', async () => {
  const home = mkdtempSync(join(tmpdir(), 'habblaud-gemini-cli-'));
  temps.push(home);
  const geminiDir = join(home, '.gemini');
  const chats = join(geminiDir, 'tmp', 'project', 'chats');
  mkdirSync(chats, { recursive: true });
  writeFileSync(join(geminiDir, 'oauth_creds.json'), '{ intentionally invalid');
  writeFileSync(join(geminiDir, 'settings.json'), '{ intentionally invalid');
  writeFileSync(join(geminiDir, 'tmp', 'project', '.project_root'), '/workspace/example\n');
  const now = Date.now();
  const file = join(chats, 'session-2026-example.jsonl');
  writeFileSync(file, [
    JSON.stringify({ sessionId: 'cli-sess-42', projectHash: 'project', startTime: new Date(now - 5_000).toISOString() }),
    JSON.stringify({ type: 'user', id: 'u1', timestamp: new Date(now - 4_000).toISOString(), content: 'Explique o projeto' }),
    JSON.stringify({ type: 'gemini', id: 'g1', timestamp: new Date(now - 2_000).toISOString(), model: 'gemini-2.5-pro', content: 'Resumo pronto.' }),
  ].join('\n') + '\n');
  utimesSync(file, new Date(now - 1_000), new Date(now - 1_000));

  expect(discoverGeminiDirs({ HOME: home }, home)).toEqual([geminiDir]);
  const accounts = new AccountsService({ dirs: [], home, env: {}, onChange: () => {}, now: () => now });
  const names = new NameStore(join(home, 'names.json'));
  const office = new Office({
    names, version: '1.0.7', startedAt: now,
    accounts: (s) => accounts.list(s), sources: () => source.sources(),
    accountName: (id) => accounts.find(id)?.detected.name, now: () => now,
  });
  const source = new GeminiSource({ accounts, office, dirs: [geminiDir], home, now: () => now });
  source.start();
  const snap = office.commit().snapshot;
  expect(snap.agents).toHaveLength(1);
  expect(snap.agents[0]).toMatchObject({ provider: 'gemini', sessionId: 'cli-sess-42', model: 'gemini-2.5-pro', title: 'Explique o projeto' });
  expect(snap.rooms[0]?.path).toBe('/workspace/example');
  expect(source.transcriptPathOf(snap.agents[0].id)).toBe(file);
  expect(source.applyHookEvent('.gemini', {
    hook_event_name: 'BeforeTool', session_id: 'cli-sess-42', transcript_path: file,
  })).toBe(true);
  expect(office.get(snap.agents[0].id)?.status).toBe('working');
  for (const hostile of ['oauth_creds.json', 'settings.json']) {
    expect(source.applyHookEvent('.gemini', {
      hook_event_name: 'BeforeTool', session_id: 'hostile-session', transcript_path: join(geminiDir, hostile),
    })).toBe(false);
  }
  expect(source.transcriptPathOf('.gemini:hostile-session')).toBeUndefined();

  const history = new GeminiHistory({
    accounts: () => accounts.entriesOf('gemini'),
    openAgentOf: (account, sessionId) => snap.agents.find((a) => a.account === account && a.sessionId === sessionId)?.id,
    now: () => now,
  });
  expect((await history.list())[0]).toMatchObject({ provider: 'gemini', sessionId: 'cli-sess-42', open: true });
  expect(history.resolve('.gemini', '../oauth_creds.json')).toEqual({ status: 400, error: 'id de sessão inválido' });
  source.stop();
});

it('reads legacy monolithic Gemini CLI JSON sessions', () => {
  const home = mkdtempSync(join(tmpdir(), 'habblaud-gemini-legacy-'));
  temps.push(home);
  const chats = join(home, 'tmp', 'project', 'chats');
  mkdirSync(chats, { recursive: true });
  writeFileSync(join(chats, 'session-legacy.json'), JSON.stringify({
    sessionId: 'legacy-1', projectHash: 'project', startTime: new Date().toISOString(),
    messages: [
      { type: 'user', id: 'u1', content: 'Revise o arquivo' },
      { type: 'gemini', id: 'g1', model: 'gemini-2.5-flash', content: 'Concluído.' },
    ],
  }));
  const files = new GeminiIndex(home).scanAll();
  expect(files).toHaveLength(1);
  expect(files[0].kind).toBe('gemini-cli-json');
  expect(readGeminiHead(files[0])).toMatchObject({ title: 'Revise o arquivo', model: 'gemini-2.5-flash' });
});
