import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../../accounts/service';
import { NameStore } from '../../model/names';
import { Office } from '../../model/office';
import { mergeGeminiSessionSummaries } from './files';
import { GeminiHistory } from './history';
import { GeminiSource, STALE_LOCK_MS } from './source';
import { createGeminiTerminalParser } from './terminal';

const dirs: string[] = [];
function tryLoadSqlite(): { DatabaseSync: new (p: string) => { exec(sql: string): void; close(): void } } | undefined {
  try {
    return createRequire(import.meta.url)('node:sqlite') as { DatabaseSync: new (p: string) => { exec(sql: string): void; close(): void } };
  } catch {
    return undefined;
  }
}
const sqlite = tryLoadSqlite();
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'habblaud-gemini-src-'));
  dirs.push(d);
  return d;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeHarness(geminiDirs: string[], nowRef: { now: number }, env: NodeJS.ProcessEnv = {}) {
  const dataDir = tempDir();
  const names = new NameStore(join(dataDir, 'names.json'));
  const accounts = new AccountsService({ dirs: [], home: dataDir, env, onChange: () => {}, now: () => nowRef.now });
  const office = new Office({
    names,
    version: '1.0.4',
    startedAt: nowRef.now,
    accounts: (s) => accounts.list(s),
    sources: () => source.sources(),
    accountName: (id) => accounts.find(id)?.detected.name,
    now: () => nowRef.now,
  });
  const source = new GeminiSource({
    accounts,
    office,
    dirs: geminiDirs,
    env,
    home: dataDir,
    now: () => nowRef.now,
    watch: false,
  });
  return { accounts, office, source };
}

describe('GeminiSource, GeminiHistory e GeminiTerminalParser', () => {
  it('ignora transcriptPath hostil apontando para credenciais ou settings dentro da conta', () => {
    const home = tempDir();
    const geminiDir = join(home, '.gemini');
    mkdirSync(geminiDir, { recursive: true });
    const nowRef = { now: Date.now() };
    const { source } = makeHarness([geminiDir], nowRef);
    source.start();
    for (const filename of ['oauth_creds.json', 'settings.json']) {
      const hostile = join(geminiDir, filename);
      writeFileSync(hostile, JSON.stringify({ sessionId: filename, messages: [{ content: 'private marker' }] }));
      expect(source.applyHookEvent('.gemini', { hook_event_name: 'BeforeTool', session_id: filename, transcript_path: hostile })).toBe(true);
      expect(source.transcriptPathOf(`.gemini:${filename}`)).toBeUndefined();
    }
    source.stop();
  });

  it('carrega sessão ativa do Antigravity (brain + transcript.jsonl), ignora lock velho e aceita hooks ao vivo', () => {
    const home = tempDir();
    const geminiDir = join(home, '.gemini');
    const activeId = '11111111-2222-3333-4444-555555555555';
    const staleId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const activeTranscript = join(geminiDir, 'antigravity', 'brain', activeId, '.system_generated', 'logs', 'transcript.jsonl');
    const presenceDir = join(geminiDir, 'antigravity', 'presence');
    mkdirSync(join(geminiDir, 'antigravity', 'brain', activeId, '.system_generated', 'logs'), { recursive: true });
    mkdirSync(presenceDir, { recursive: true });

    const now = Date.parse('2026-12-04T12:00:00Z');
    const nowRef = { now };

    writeFileSync(
      activeTranscript,
      [
        JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-04T11:59:00Z', content: 'Implemente o recurso' }),
        JSON.stringify({
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          created_at: '2026-12-04T11:59:10Z',
          model: 'gemini-4-hydrogen-high',
          input_tokens: 1000,
          cache_read_tokens: 500,
          output_tokens: 200,
          tool_calls: [{ name: 'edit_file', args: { Path: '/Users/dev/meu-app/src/app.ts' } }],
        }),
      ].join('\n') + '\n',
      'utf8',
    );
    utimesSync(activeTranscript, new Date(now - 5_000), new Date(now - 5_000));

    // Lock velho de crash (sem transcript) deve ser ignorado
    const staleLock = join(presenceDir, `${staleId}.lock`);
    writeFileSync(staleLock, '', 'utf8');
    const veryOld = new Date(now - STALE_LOCK_MS - 60_000);
    utimesSync(staleLock, veryOld, veryOld);

    const { office, source } = makeHarness([geminiDir], nowRef);
    source.boot();

    const snap = office.commit().snapshot;
    expect(snap.accounts.some((a) => a.provider === 'gemini')).toBe(true);
    expect(snap.agents).toHaveLength(1);
    expect(snap.agents[0]).toMatchObject({
      provider: 'gemini',
      sessionId: activeId,
      status: 'working',
      model: 'gemini-4-hydrogen-high',
      title: 'Implemente o recurso',
    });
    expect(source.transcriptPathOf(snap.agents[0].id)).toBe(activeTranscript);

    // Hook Stop do Antigravity coloca o agente em idle imediatamente
    nowRef.now += 2_000;
    const ok = source.applyHookEvent('.gemini', {
      hookEventName: 'Stop',
      conversationId: activeId,
      cwd: '/Users/dev/meu-app',
      terminationReason: 'NO_TOOL_CALL',
    });
    expect(ok).toBe(true);
    expect(office.get(snap.agents[0].id)?.status).toBe('idle');

    // Hook BeforeTool + Notification do Gemini CLI cria e atualiza outra sessão ao vivo
    const cliId = 'cli-live-1';
    nowRef.now += 1_000;
    expect(
      source.applyHookEvent('.gemini', {
        hook_event_name: 'BeforeTool',
        session_id: cliId,
        cwd: '/Users/dev/outro-proj',
        tool_name: 'run_shell_command',
        tool_input: { command: 'npm test' },
      }),
    ).toBe(true);
    expect(office.get(`.gemini:${cliId}`)?.status).toBe('working');

    nowRef.now += 1_000;
    expect(
      source.applyHookEvent('.gemini', {
        hook_event_name: 'Notification',
        session_id: cliId,
        cwd: '/Users/dev/outro-proj',
        notification_type: 'tool_permission',
      }),
    ).toBe(true);
    expect(office.get(`.gemini:${cliId}`)?.status).toBe('waiting');

    nowRef.now += 1_000;
    expect(
      source.applyHookEvent('.gemini', {
        hook_event_name: 'SessionEnd',
        session_id: cliId,
      }),
    ).toBe(true);
    expect(office.get(`.gemini:${cliId}`)?.status).toBe('offline');
    source.stop();
  });

  it('descobre sessões do Gemini CLI (.jsonl e .json) com .project_root e lista no GeminiHistory', async () => {
    const home = tempDir();
    const geminiDir = join(home, '.gemini');
    const hash = 'a1b2c3d4';
    const chatsDir = join(geminiDir, 'tmp', hash, 'chats');
    mkdirSync(chatsDir, { recursive: true });
    writeFileSync(join(geminiDir, 'tmp', hash, '.project_root'), '/Users/dev/cli-repo\n', 'utf8');

    const now = Date.parse('2026-12-04T15:00:00Z');
    const nowRef = { now };
    const chatFile = join(chatsDir, 'session-2026-12-04-abc.jsonl');
    writeFileSync(
      chatFile,
      [
        JSON.stringify({ sessionId: 'cli-sess-42', projectHash: hash, startTime: '2026-12-04T14:55:00Z', lastUpdated: '2026-12-04T14:59:00Z' }),
        JSON.stringify({ type: 'user', id: 'u1', timestamp: '2026-12-04T14:55:01Z', content: 'Explique o projeto' }),
        JSON.stringify({ type: 'gemini', id: 'g1', timestamp: '2026-12-04T14:59:00Z', model: 'gemini-2.5-pro', content: 'Aqui está o resumo.' }),
      ].join('\n') + '\n',
      'utf8',
    );
    utimesSync(chatFile, new Date(now - 10_000), new Date(now - 10_000));

    const { accounts, office, source } = makeHarness([geminiDir], nowRef);
    source.boot();

    const snap = office.commit().snapshot;
    expect(snap.agents).toHaveLength(1);
    expect(snap.agents[0]).toMatchObject({ provider: 'gemini', sessionId: 'cli-sess-42', status: 'idle', model: 'gemini-2.5-pro' });
    expect(snap.rooms[0]?.path).toBe('/Users/dev/cli-repo');

    const history = new GeminiHistory({
      accounts: () => accounts.entriesOf('gemini'),
      openAgentOf: (acc, sid) => snap.agents.find((a) => a.account === acc && a.sessionId === sid)?.id,
      now: () => nowRef.now,
    });
    const recent = await history.list();
    expect(recent).toHaveLength(1);
    expect(recent[0]).toMatchObject({ account: '.gemini', provider: 'gemini', sessionId: 'cli-sess-42', project: '/Users/dev/cli-repo', open: true });

    const resolved = history.resolve('.gemini', 'cli-sess-42');
    expect('path' in resolved).toBe(true);
    expect(history.resolve('.gemini', '../etc/passwd')).toEqual({ status: 400, error: 'id de sessão inválido' });
    source.stop();
  });

  it('GeminiTerminalParser converte Antigravity JSONL, Gemini CLI JSONL e JSON multilinha', () => {
    const p1 = createGeminiTerminalParser();
    const e1 = [
      ...p1.push(JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: '2026-12-04T10:00:00Z', content: 'Oi' })),
      ...p1.push(
        JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          created_at: '2026-12-04T10:00:01Z',
          thinking: 'Verificando arquivo',
          tool_calls: [{ name: 'read_file', args: { Path: '/a/b.ts' } }],
        }),
      ),
      ...p1.push(JSON.stringify({ step_index: 2, type: 'GENERIC', status: 'DONE', created_at: '2026-12-04T10:00:02Z', content: 'conteudo ok' })),
      ...p1.push(JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', created_at: '2026-12-04T10:00:03Z', content: 'Feito!' })),
    ];
    expect(e1.map((x) => x.kind)).toEqual(['user', 'thinking', 'tool', 'result', 'assistant']);

    // JSON legado formatado em múltiplas linhas
    const p2 = createGeminiTerminalParser();
    const pretty = JSON.stringify(
      {
        sessionId: 'leg',
        startTime: '2026-12-04T10:00:00Z',
        messages: [
          { type: 'user', id: 'u1', timestamp: '2026-12-04T10:00:01Z', content: 'Rode ls' },
          {
            type: 'gemini',
            id: 'g1',
            timestamp: '2026-12-04T10:00:02Z',
            toolCalls: [{ id: 'tc1', name: 'run_shell_command', args: { command: 'ls' }, result: 'README.md' }],
            content: 'Pronto',
          },
        ],
      },
      null,
      2,
    );
    const e2 = pretty.split('\n').flatMap((l) => p2.push(l));
    expect(e2.map((x) => x.kind)).toEqual(['user', 'tool', 'result', 'assistant']);
  });

  it('usa transcript_full.jsonl para título truncado, agrupa worktree T3 no projeto real, move da sala provisória e usa resumo de sessão', () => {
    const home = tempDir();
    const geminiDir = join(home, '.gemini');
    const sT3 = '22222222-3333-4444-5555-666666666666';
    const sLocal = '77777777-8888-4999-aaaa-bbbbbbbbbbbb';
    const logsT3 = join(geminiDir, 'antigravity-acp', 'brain', sT3, '.system_generated', 'logs');
    const logsLocal = join(geminiDir, 'antigravity', 'brain', sLocal, '.system_generated', 'logs');
    mkdirSync(logsT3, { recursive: true });
    mkdirSync(logsLocal, { recursive: true });

    const now = Date.parse('2026-12-04T12:00:00Z');
    const nowRef = { now };

    // Sessão T3: transcript compacto truncou dentro de <t3_code_instructions>, sem read_file ainda
    const compactT3 = join(logsT3, 'transcript.jsonl');
    const fullT3 = join(logsT3, 'transcript_full.jsonl');
    writeFileSync(
      compactT3,
      `${JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        created_at: '2026-12-04T11:59:50Z',
        content: '<t3_code_instructions>\n## T3 Code\ninstrucoes truncadas...',
        truncated_fields: ['content'],
      })}\n`,
      'utf8',
    );
    writeFileSync(
      fullT3,
      `${JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        created_at: '2026-12-04T11:59:50Z',
        content: '<t3_code_instructions>regras</t3_code_instructions><user_request>[T3 Code: msg]\n\nIntegre o suporte ao Gemini</user_request>',
      })}\n`,
      'utf8',
    );
    utimesSync(compactT3, new Date(now - 5_000), new Date(now - 5_000));

    // Sessão local do Antigravity (pergunta pura sem read_file do projeto): projeto vem de HABBLAUD_GEMINI_SESSIONS
    const compactLocal = join(logsLocal, 'transcript.jsonl');
    writeFileSync(
      compactLocal,
      `${JSON.stringify({
        step_index: 0,
        type: 'USER_INPUT',
        created_at: '2026-12-04T11:58:00Z',
        content: 'Qual a diferença entre os modelos?',
      })}\n`,
      'utf8',
    );
    utimesSync(compactLocal, new Date(now - 5_000), new Date(now - 5_000));

    const env: NodeJS.ProcessEnv = {
      HABBLAUD_T3_PROJECTS: JSON.stringify({ habblaud: 'C:\\Users\\ExampleUser\\habblaud', demoproject: 'C:\\www\\DemoProject' }),
      HABBLAUD_GEMINI_SESSIONS: JSON.stringify({ [sLocal]: { cwd: 'file:///c%3A/www/DemoProject' } }),
    };

    const { office, source } = makeHarness([geminiDir], nowRef, env);
    source.boot();

    let snap = office.commit().snapshot;
    const localAgent = snap.agents.find((a) => a.sessionId === sLocal);
    const t3Agent = snap.agents.find((a) => a.sessionId === sT3);
    expect(localAgent?.roomId).toBe('C:\\www\\DemoProject');
    expect(t3Agent?.title).toBe('Integre o suporte ao Gemini');
    // Ainda sem read_file: sala provisória legível (não hash)
    expect(t3Agent?.roomId).toBe('Gemini');

    // Agora a sessão T3 lê um arquivo numa worktree do T3 com Path JSON-codificado
    nowRef.now += 2_000;
    appendFileSync(
      compactT3,
      `${JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-04T12:00:02Z',
        tool_calls: [{ name: 'read_file', args: { Path: '"C:\\\\Users\\\\ExampleUser\\\\.t3\\\\worktrees\\\\habblaud\\\\branch-1\\\\package.json"' } }],
      })}\n`,
      'utf8',
    );
    source.poll();
    snap = office.commit().snapshot;
    const moved = snap.agents.find((a) => a.sessionId === sT3);
    expect(moved?.roomId).toBe('C:\\Users\\ExampleUser\\habblaud');
    // Sala provisória vazia foi removida
    expect(snap.rooms.map((r) => r.id)).toEqual(['C:\\www\\DemoProject', 'C:\\Users\\ExampleUser\\habblaud']);
    source.stop();
  });

  it('usa resumos de HABBLAUD_GEMINI_SESSIONS e cai na 1ª frase real sem o prefixo de sub-agent (funciona mesmo sem node:sqlite)', async () => {
    const home = tempDir();
    const dirOrq = join(home, '.t3', 'userdata', 'providers', 'antigravity', createHash('sha256').update('antigravity_example-account-a').digest('hex'));
    const now = Date.parse('2026-12-04T14:35:00Z');
    const nowRef = { now };
    const s1 = '433c12b2-8645-423f-8cc6-b6f3dff9de65';
    const s2 = 'dbfb309f-a105-4aae-8dbd-27d0e6df07b1';
    const sFallback = '99999999-aaaa-4bbb-8ccc-dddddddddddd';

    for (const [sid, prompt] of [
      [s1, 'Act as the review sub-agent for this task.\n\nSOMENTE LEITURA. Revise servidor e privacidade.'],
      [s2, '<USER_REQUEST>\nAct as the review sub-agent for this task.\n\nSOMENTE LEITURA. Revise hook e UI.\n</USER_REQUEST>'],
      [sFallback, 'Act as the research sub-agent for this task.\n\nPrimeira frase real quando não há thread no T3.\nSegunda linha.'],
    ] as const) {
      const logs = join(dirOrq, 'antigravity-acp', 'brain', sid, '.system_generated', 'logs');
      mkdirSync(logs, { recursive: true });
      const file = join(logs, 'transcript.jsonl');
      writeFileSync(
        file,
        `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: '2026-12-04T14:30:00Z', content: prompt })}\n` +
          `${JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-04T14:30:05Z', tool_calls: [{ name: 'read_file', args: { Path: '"C:\\\\Users\\\\ExampleUser\\\\habblaud\\\\package.json"' } }] })}\n`,
        'utf8',
      );
      utimesSync(file, new Date(now - 2_000), new Date(now - 2_000));
    }

    const dockerEnv: NodeJS.ProcessEnv = {
      HABBLAUD_GEMINI_SESSIONS: JSON.stringify({
        [s1]: { cwd: 'C:\\Users\\ExampleUser\\habblaud', taskTitle: 'Revisão Gemini: servidor e privacidade' },
        [s2]: { cwd: 'C:\\Users\\ExampleUser\\habblaud', taskTitle: 'Revisão Gemini: hook e interface' },
      }),
    };
    const dockerRun = makeHarness([dirOrq], nowRef, dockerEnv);
    dockerRun.source.boot();
    const dockerSnap = dockerRun.office.commit().snapshot;
    expect(dockerSnap.agents.find((a) => a.sessionId === s1)?.title).toBe('Revisão Gemini: servidor e privacidade');
    expect(dockerSnap.agents.find((a) => a.sessionId === s2)?.title).toBe('Revisão Gemini: hook e interface');
    expect(dockerSnap.agents.find((a) => a.sessionId === sFallback)?.title).toBe('Primeira frase real quando não há thread no T3.');

    const history = new GeminiHistory({
      accounts: () => dockerRun.source.accountEntries().map((e) => ({ id: e.id, dir: e.dir })),
      openAgentOf: () => undefined,
      env: dockerEnv,
      now: () => nowRef.now,
    });
    const recent = await history.list();
    expect(recent.find((r) => r.sessionId === s1)?.title).toBe('Revisão Gemini: servidor e privacidade');
    expect(recent.find((r) => r.sessionId === s2)?.title).toBe('Revisão Gemini: hook e interface');
    expect(recent.find((r) => r.sessionId === sFallback)?.title).toBe('Primeira frase real quando não há thread no T3.');
    dockerRun.source.stop();
  });

  it.skipIf(!sqlite)('lê o título real de tarefas delegadas do T3 direto de statev2.sqlite (Node >=22.13)', async () => {
    const home = tempDir();
    const t3Root = join(home, '.t3');
    const userdataDir = join(t3Root, 'userdata');
    const instOrq = 'antigravity_example-account-a';
    const hashOrq = createHash('sha256').update(instOrq).digest('hex');
    const dirOrq = join(userdataDir, 'providers', 'antigravity', hashOrq);
    mkdirSync(userdataDir, { recursive: true });
    writeFileSync(
      join(userdataDir, 'settings.json'),
      JSON.stringify({
        providerInstances: {
          [instOrq]: { driver: 'antigravity', enabled: true, displayName: 'example-account-a' },
        },
      }),
      'utf8',
    );

    const db = new sqlite!.DatabaseSync(join(userdataDir, 'statev2.sqlite'));
    db.exec(`
      CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT, deleted_at TEXT);
      CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, deleted_at TEXT);
      CREATE TABLE orchestration_v2_projection_provider_threads (provider_thread_id TEXT PRIMARY KEY, thread_id TEXT, driver TEXT, updated_at TEXT);
      CREATE TABLE orchestration_v2_projection_provider_turns (provider_turn_id TEXT PRIMARY KEY, thread_id TEXT, started_at TEXT);
      INSERT INTO projection_projects VALUES ('p1', 'habblaud', 'C:\\Users\\ExampleUser\\habblaud', NULL);
      INSERT INTO orchestration_v2_projection_threads VALUES
        ('thread:delegated-task:cmd:rev-1', 'p1', 'Revisão Gemini: servidor e privacidade', NULL),
        ('thread:delegated-task:cmd:rev-2', 'p1', 'Revisão Gemini: hook e interface', NULL);
      INSERT INTO orchestration_v2_projection_provider_threads VALUES
        ('provider-thread:provider:antigravity:provider-instance:antigravity_example-account-a:native-thread:433c12b2-8645-423f-8cc6-b6f3dff9de65', 'thread:delegated-task:cmd:rev-1', 'antigravity', '2026-12-04T14:30:00Z');
      INSERT INTO orchestration_v2_projection_provider_turns VALUES
        ('provider-turn:provider:antigravity:native-turn:provider-instance%3Aantigravity_example-account-a%3Adbfb309f-a105-4aae-8dbd-27d0e6df07b1%3Aturn%3A1', 'thread:delegated-task:cmd:rev-2', '2026-12-04T14:31:00Z');
    `);
    db.close();

    const now = Date.parse('2026-12-04T14:35:00Z');
    const nowRef = { now };
    const s1 = '433c12b2-8645-423f-8cc6-b6f3dff9de65';
    const s2 = 'dbfb309f-a105-4aae-8dbd-27d0e6df07b1';
    const sFallback = '99999999-aaaa-4bbb-8ccc-dddddddddddd';

    for (const [sid, prompt] of [
      [s1, 'Act as the review sub-agent for this task.\n\nSOMENTE LEITURA. Revise servidor e privacidade.'],
      [s2, '<USER_REQUEST>\nAct as the review sub-agent for this task.\n\nSOMENTE LEITURA. Revise hook e UI.\n</USER_REQUEST>'],
      [sFallback, 'Act as the research sub-agent for this task.\n\nPrimeira frase real quando não há thread no T3.\nSegunda linha.'],
    ] as const) {
      const logs = join(dirOrq, 'antigravity-acp', 'brain', sid, '.system_generated', 'logs');
      mkdirSync(logs, { recursive: true });
      const file = join(logs, 'transcript.jsonl');
      writeFileSync(
        file,
        `${JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: '2026-12-04T14:30:00Z', content: prompt })}\n` +
          `${JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: '2026-12-04T14:30:05Z', tool_calls: [{ name: 'read_file', args: { Path: '"C:\\\\Users\\\\ExampleUser\\\\habblaud\\\\package.json"' } }] })}\n`,
        'utf8',
      );
      utimesSync(file, new Date(now - 2_000), new Date(now - 2_000));
    }

    const { office, source } = makeHarness([dirOrq], nowRef, { HABBLAUD_T3_DIR: t3Root });
    source.boot();
    const snap = office.commit().snapshot;
    expect(snap.agents.find((a) => a.sessionId === s1)?.title).toBe('Revisão Gemini: servidor e privacidade');
    expect(snap.agents.find((a) => a.sessionId === s2)?.title).toBe('Revisão Gemini: hook e interface');
    expect(snap.agents.find((a) => a.sessionId === sFallback)?.title).toBe('Primeira frase real quando não há thread no T3.');
    source.stop();

    const merged = mergeGeminiSessionSummaries([dirOrq], t3Root, undefined, 7 * 86_400_000, now);
    expect(merged.get(s1)?.taskTitle).toBe('Revisão Gemini: servidor e privacidade');
    expect(merged.get(s2)?.taskTitle).toBe('Revisão Gemini: hook e interface');
  });
});
