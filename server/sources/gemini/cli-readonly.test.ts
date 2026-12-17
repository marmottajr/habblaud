import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../../accounts/service';
import { NameStore } from '../../model/names';
import { Office } from '../../model/office';
import { symlinkOrSkip } from '../../test/fixtures';
import { discoverGeminiDirs } from './accounts';
import { GeminiHistory } from './history';
import { GeminiIndex, HEAD_SCAN_BYTES, MAX_JSON_SESSION_BYTES, readGeminiHead } from './files';
import { createGeminiState, inferWorkspacePath, normalizeGeminiWorkspace, parseGeminiJsonSession, parseGeminiLine } from './session';
import { GeminiSource } from './source';
import { createGeminiTerminalParser } from './terminal';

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

describe('Gemini CLI parser (session.ts)', () => {
  it('interpreta prompts, tokens, write_todos, ferramentas, awaiting_approval, pensamentos, erros e máscara de segredos', () => {
    const state = createGeminiState();
    const t0 = 1_700_000_000_000;
    const secret = `sk-ant-${'a'.repeat(40)}`;

    const head = parseGeminiLine(state, JSON.stringify({ sessionId: 'sess-parse-1', projectHash: 'p1', cwd: '/proj/app', startTime: t0 }), { idPrefix: 'g', now: t0 });
    expect(head.signals[0]).toMatchObject({ type: 'meta', meta: { sessionId: 'sess-parse-1', cwd: '/proj/app' } });

    const user = parseGeminiLine(state, JSON.stringify({ type: 'user', id: 'u1', timestamp: t0 + 1000, content: `Analise usando ${secret}` }), { idPrefix: 'g', now: t0 + 1000 });
    expect(state.turnOpen).toBe(true);
    expect(state.title).not.toContain(secret);
    expect(user.signals).toEqual([{ type: 'turnStart' }]);

    const awaiting = parseGeminiLine(state, JSON.stringify({
      type: 'gemini',
      id: 'g1',
      timestamp: t0 + 2000,
      model: 'gemini-2.5-pro',
      tokens: { input: 120, output: 30, thoughts: 50 },
      toolCalls: [
        {
          id: 'tc-todo',
          name: 'write_todos',
          status: 'completed',
          args: { todos: [{ id: '1', description: 'Ler código', status: 'completed' }, { id: '2', description: 'Rodar testes', status: 'in_progress' }] },
        },
        {
          id: 'tc-shell',
          name: 'run_shell_command',
          status: 'awaiting_approval',
          args: { command: 'npm test', dir_path: '/proj/app' },
        },
      ],
    }), { idPrefix: 'g', now: t0 + 2000 });
    expect(state.stats).toMatchObject({ tokensIn: 120, tokensOut: 80, toolCalls: 2 });
    expect(state.tasks.map((t) => [t.title, t.status])).toEqual([['Ler código', 'completed'], ['Rodar testes', 'in_progress']]);
    expect(awaiting.signals).toEqual([{ type: 'waiting', reason: 'aprovar uma ferramenta' }]);

    // Mesma mensagem `g1` regravada com status `executing` e depois com tokens finais atualizados: não duplica tokens nem toolCalls.
    parseGeminiLine(state, JSON.stringify({
      type: 'gemini',
      id: 'g1',
      timestamp: t0 + 2500,
      model: 'gemini-2.5-pro',
      tokens: { input: 120, output: 30, thoughts: 50 },
      toolCalls: [
        { id: 'tc-todo', name: 'write_todos', status: 'completed', args: {} },
        { id: 'tc-shell', name: 'run_shell_command', status: 'executing', args: { command: 'npm test', dir_path: '/proj/app' } },
      ],
    }), { idPrefix: 'g', now: t0 + 2500 });
    expect(state.stats).toMatchObject({ tokensIn: 120, tokensOut: 80, toolCalls: 2 });

    parseGeminiLine(state, JSON.stringify({
      type: 'gemini',
      id: 'g1',
      timestamp: t0 + 2800,
      tokens: { input: 120, output: 45, thoughts: 50 },
      toolCalls: [
        { id: 'tc-shell', name: 'run_shell_command', status: 'completed', args: { command: 'npm test', dir_path: '/proj/app' } },
      ],
    }), { idPrefix: 'g', now: t0 + 2800 });
    expect(state.stats).toMatchObject({ tokensIn: 120, tokensOut: 95, toolCalls: 2 });

    const thinking = parseGeminiLine(state, JSON.stringify({
      type: 'gemini',
      id: 'g2',
      timestamp: t0 + 3000,
      thoughts: [{ subject: 'Plano', description: 'Verificando saída' }],
    }), { idPrefix: 'g', now: t0 + 3000 });
    expect(thinking.signals).toEqual([{ type: 'progress' }]);
    expect(thinking.activities[0]?.activity.kind).toBe('think');

    const errLine = parseGeminiLine(state, JSON.stringify({ type: 'error', id: 'e1', timestamp: t0 + 4000, content: `Falha com ${secret}` }), { idPrefix: 'g', now: t0 + 4000 });
    expect(errLine.activities[0]?.activity.error).toBe(true);
    expect(errLine.activities[0]?.activity.text).not.toContain(secret);

    const done = parseGeminiLine(state, JSON.stringify({ type: 'gemini', id: 'g3', timestamp: t0 + 5000, content: 'Tudo certo!' }), { idPrefix: 'g', now: t0 + 5000 });
    expect(state.turnOpen).toBe(false);
    expect(done.signals).toEqual([{ type: 'turnEnd' }]);

    const jsonState = createGeminiState();
    const jsonRes = parseGeminiJsonSession(jsonState, JSON.stringify({
      sessionId: 'legacy-2',
      startTime: t0,
      messages: [
        { type: 'user', id: 'u1', content: 'Oi' },
        { type: 'gemini', id: 'g1', toolCalls: [{ name: 'run_shell_command', status: 'awaiting_approval', args: { command: 'ls' } }] },
      ],
    }), { idPrefix: 'g', now: t0 });
    expect(jsonRes.signals.some((s) => s.type === 'waiting')).toBe(true);
  });

  it('normaliza e deduz workspace em POSIX, Windows e file:// ignorando pastas .gemini', () => {
    expect(normalizeGeminiWorkspace('file:///C:/www/Habblaud/src/index.ts')).toBe('C:\\www\\Habblaud\\src');
    expect(normalizeGeminiWorkspace('/Users/ana/.gemini/tmp/abc/session.jsonl')).toBeUndefined();
    expect(inferWorkspacePath(['/home/ana/loja/src/a.ts', '/home/ana/loja/test/b.ts'])).toBe('/home/ana/loja');
    expect(inferWorkspacePath(['/Users/ana/p1/a.ts', '/Users/ana/p2/b.ts'])).toBe('/Users/ana/p1');
  });

  it('arquivo ainda sem o sessionId no começo não fixa o nome do arquivo no cache: o id real vale quando aparece', () => {
    const home = mkdtempSync(join(tmpdir(), 'habblaud-gemini-idcache-'));
    temps.push(home);
    const chats = join(home, 'tmp', 'proj', 'chats');
    mkdirSync(chats, { recursive: true });
    const file = join(chats, 'session-provisorio.jsonl');
    writeFileSync(file, '{"type":"info"');
    const index = new GeminiIndex(home);
    expect(index.scanAll().map((f) => f.sessionId)).toEqual(['session-provisorio']);
    writeFileSync(file, JSON.stringify({ sessionId: 'sess-real', projectHash: 'proj' }) + '\n');
    expect(index.scanAll().map((f) => f.sessionId)).toEqual(['sess-real']);
  });

  it('readGeminiHead lê só os primeiros 256 KB de arquivos .jsonl e recentlyModified filtra mtime antes de abrir', () => {
    const home = mkdtempSync(join(tmpdir(), 'habblaud-gemini-head-'));
    temps.push(home);
    const chats = join(home, 'tmp', 'proj', 'chats');
    mkdirSync(chats, { recursive: true });
    const now = Date.now();

    const oldFile = join(chats, 'session-old.jsonl');
    writeFileSync(oldFile, JSON.stringify({ sessionId: 'sess-old', startTime: new Date(now - 86_400_000).toISOString() }) + '\n');
    const oldDate = new Date(now - 86_400_000);
    utimesSync(oldFile, oldDate, oldDate);

    const recentFile = join(chats, 'session-recent.jsonl');
    writeFileSync(recentFile, [
      JSON.stringify({ sessionId: 'sess-recent', projectHash: 'proj', startTime: new Date(now - 5_000).toISOString() }),
      JSON.stringify({ type: 'user', id: 'u1', content: 'Título no começo' }),
      JSON.stringify({ type: 'info', id: 'pad', content: 'p'.repeat(HEAD_SCAN_BYTES + 16_384) }),
      JSON.stringify({ type: 'gemini', id: 'g-after-head', model: 'modelo-apos-256kb', content: 'No fim' }),
    ].join('\n') + '\n');
    utimesSync(recentFile, new Date(now), new Date(now));

    const index = new GeminiIndex(home, () => now);
    const recent = index.recentlyModified(30 * 60_000);
    expect(recent.map((f) => f.sessionId)).toEqual(['sess-recent']);
    const head = readGeminiHead(recent[0]);
    expect(head.title).toBe('Título no começo');
    expect(head.model).toBeUndefined();
  });
});

describe('GeminiSource: waiting e arquivos grandes (.jsonl > 16 MB)', () => {
  it('reflete awaiting_approval como status waiting no escritório e volta a working/idle', () => {
    const home = mkdtempSync(join(tmpdir(), 'habblaud-gemini-wait-'));
    temps.push(home);
    const geminiDir = join(home, '.gemini');
    const chats = join(geminiDir, 'tmp', 'proj', 'chats');
    mkdirSync(chats, { recursive: true });
    writeFileSync(join(geminiDir, 'tmp', 'proj', '.project_root'), '/workspace/wait-app\n');
    let now = Date.now();
    const file = join(chats, 'session-wait.jsonl');
    writeFileSync(file, [
      JSON.stringify({ sessionId: 'sess-wait-1', projectHash: 'proj', startTime: new Date(now - 3_000).toISOString() }),
      JSON.stringify({ type: 'user', id: 'u1', timestamp: new Date(now - 2_000).toISOString(), content: 'Rode os testes' }),
      JSON.stringify({
        type: 'gemini',
        id: 'g1',
        timestamp: new Date(now - 1_000).toISOString(),
        toolCalls: [{ id: 't1', name: 'run_shell_command', status: 'awaiting_approval', args: { command: 'npm test' } }],
      }),
    ].join('\n') + '\n');

    const accounts = new AccountsService({ dirs: [], home, env: {}, onChange: () => {}, now: () => now });
    const office = new Office({
      names: new NameStore(null), version: '1.0.7', startedAt: now,
      accounts: (s) => accounts.list(s), sources: () => source.sources(),
      accountName: (id) => accounts.find(id)?.detected.name, now: () => now,
    });
    const source = new GeminiSource({ accounts, office, dirs: [geminiDir], home, now: () => now });
    source.poll(true);
    let agent = office.commit().snapshot.agents[0];
    expect(agent).toMatchObject({ status: 'waiting', waitingFor: 'aprovar uma ferramenta' });

    now += 3_000;
    appendFileSync(file, JSON.stringify({
      type: 'gemini',
      id: 'g2',
      timestamp: new Date(now).toISOString(),
      toolCalls: [{ id: 't1', name: 'run_shell_command', status: 'executing', args: { command: 'npm test' } }],
    }) + '\n');
    utimesSync(file, new Date(now), new Date(now));
    source.poll();
    agent = office.commit().snapshot.agents[0];
    expect(agent.status).toBe('working');
    expect(agent.waitingFor).toBeUndefined();

    now += 3_000;
    appendFileSync(file, JSON.stringify({ type: 'gemini', id: 'g3', timestamp: new Date(now).toISOString(), content: 'Passou!' }) + '\n');
    utimesSync(file, new Date(now), new Date(now));
    source.poll();
    expect(office.commit().snapshot.agents[0].status).toBe('idle');
  });

  it('mantém sessões .jsonl acima de 16 MB vivas com FileTail, enquanto ignora .json monolítico acima do limite', () => {
    const home = mkdtempSync(join(tmpdir(), 'habblaud-gemini-large-'));
    temps.push(home);
    const geminiDir = join(home, '.gemini');
    const chats = join(geminiDir, 'tmp', 'proj', 'chats');
    mkdirSync(chats, { recursive: true });
    writeFileSync(join(geminiDir, 'tmp', 'proj', '.project_root'), '/workspace/large-app\n');
    const now = Date.now();

    const jsonlFile = join(chats, 'session-huge.jsonl');
    writeFileSync(jsonlFile, [
      JSON.stringify({ sessionId: 'sess-huge-jsonl', projectHash: 'proj', startTime: new Date(now - 10_000).toISOString() }),
      JSON.stringify({ type: 'user', id: 'u1', timestamp: new Date(now - 9_000).toISOString(), content: 'Título preservado do cabeçalho' }),
    ].join('\n') + '\n');
    const fillerLine = JSON.stringify({ type: 'info', id: 'pad', content: 'x'.repeat(256 * 1024) }) + '\n';
    const count = Math.ceil((MAX_JSON_SESSION_BYTES + 512 * 1024) / Buffer.byteLength(fillerLine));
    for (let i = 0; i < count; i++) appendFileSync(jsonlFile, fillerLine);
    appendFileSync(jsonlFile, JSON.stringify({
      type: 'gemini',
      id: 'g-tail',
      timestamp: new Date(now - 1_000).toISOString(),
      model: 'gemini-2.5-pro',
      toolCalls: [{ id: 't1', name: 'run_shell_command', status: 'executing', args: { command: 'npm run build' } }],
    }) + '\n');
    utimesSync(jsonlFile, new Date(now), new Date(now));

    const hugeJson = join(chats, 'session-huge-legacy.json');
    writeFileSync(hugeJson, `{"sessionId":"sess-huge-json","padding":"${'y'.repeat(MAX_JSON_SESSION_BYTES + 1024)}"}`);
    utimesSync(hugeJson, new Date(now), new Date(now));

    const accounts = new AccountsService({ dirs: [], home, env: {}, onChange: () => {}, now: () => now });
    const office = new Office({
      names: new NameStore(null), version: '1.0.7', startedAt: now,
      accounts: (s) => accounts.list(s), sources: () => source.sources(),
      accountName: (id) => accounts.find(id)?.detected.name, now: () => now,
    });
    const source = new GeminiSource({ accounts, office, dirs: [geminiDir], home, now: () => now, tailBytes: 64 * 1024 });
    source.poll(true);
    const agents = office.commit().snapshot.agents;
    expect(agents.map((a) => a.sessionId)).toEqual(['sess-huge-jsonl']);
    expect(agents[0]).toMatchObject({
      sessionId: 'sess-huge-jsonl',
      title: 'Título preservado do cabeçalho',
      model: 'gemini-2.5-pro',
      status: 'working',
    });
  });
});

describe('GeminiTerminalParser (terminal.ts)', () => {
  it('formata conversa .jsonl e .json multilinha, deduplica ids e mascara segredos (incluindo OAuth Google/T3/Antigravity)', () => {
    const parser = createGeminiTerminalParser();
    const secret = `ghp_${'Z'.repeat(36)}`;
    const googleApiKey = `AIza${'B'.repeat(35)}`;
    const googleAccess = `ya29.${'c'.repeat(40)}`;
    const googleRefresh = `1//0g${'R'.repeat(40)}`;
    const googleClientSecret = `GOCSPX-${'S'.repeat(28)}`;
    const t0 = '2026-12-08T10:00:00.000Z';

    const e1 = parser.push(JSON.stringify({
      type: 'user',
      id: 'm1',
      timestamp: t0,
      content: `Tokens: ${secret} ${googleApiKey} ${googleAccess} ${googleRefresh} ${googleClientSecret}`,
    }));
    expect(e1).toHaveLength(1);
    expect(e1[0]).toMatchObject({ kind: 'user', id: 'm1:u' });
    const uText = e1[0].kind === 'user' ? e1[0].text : '';
    for (const tok of [secret, googleApiKey, googleAccess, googleRefresh, googleClientSecret]) {
      expect(uText).not.toContain(tok);
    }
    // Deduplicação do mesmo id
    expect(parser.push(JSON.stringify({ type: 'user', id: 'm1', timestamp: t0, content: 'repetido' }))).toEqual([]);

    const e2 = parser.push(JSON.stringify({
      type: 'gemini',
      id: 'm2',
      timestamp: t0,
      thoughts: [{ subject: 'Análise', description: 'Checando pacote' }],
      toolCalls: [{ id: 'call-1', name: 'run_shell_command', status: 'error', args: { command: 'npm test' }, result: { output: `Erro com ${secret}` } }],
      content: 'Corrigi o problema.',
    }));
    expect(e2.map((x) => x.kind)).toEqual(['thinking', 'tool', 'result', 'assistant']);
    const resEntry = e2.find((x) => x.kind === 'result');
    expect(resEntry).toMatchObject({ kind: 'result', toolUseId: 'call-1', error: true });
    expect(resEntry?.kind === 'result' ? resEntry.text : '').not.toContain(secret);

    const e3 = parser.push(JSON.stringify({ type: 'error', id: 'm3', timestamp: t0, content: 'Limite excedido' }));
    expect(e3).toEqual([expect.objectContaining({ kind: 'system', level: 'error', text: 'Limite excedido' })]);

    // JSON legado formatado em múltiplas linhas
    const multiParser = createGeminiTerminalParser();
    const pretty = JSON.stringify({
      sessionId: 'leg-pretty',
      startTime: t0,
      messages: [
        { type: 'user', id: 'u1', content: 'Pergunta multilinha' },
        { type: 'gemini', id: 'g1', content: 'Resposta multilinha' },
      ],
    }, null, 2).split('\n');
    const collected = pretty.flatMap((line) => multiParser.push(line));
    expect(collected.map((x) => x.kind)).toEqual(['user', 'assistant']);
  });
});

describe('Gemini contenção de symlink e junction', () => {
  it('ignora pasta junction apontando para fora da conta no índice e no histórico', async () => {
    const root = mkdtempSync(join(tmpdir(), 'habblaud-gemini-junc-'));
    temps.push(root);
    const geminiDir = join(root, '.gemini');
    const outside = join(root, 'outside-chats');
    mkdirSync(join(geminiDir, 'tmp', 'proj'), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'session-escaped.jsonl'), JSON.stringify({ sessionId: 'escaped-1', startTime: new Date().toISOString() }) + '\n');
    symlinkSync(outside, join(geminiDir, 'tmp', 'proj', 'chats'), 'junction');

    expect(new GeminiIndex(geminiDir).scanAll()).toEqual([]);
    const history = new GeminiHistory({ accounts: () => [{ id: '.gemini', dir: geminiDir }], openAgentOf: () => undefined });
    expect(await history.list()).toEqual([]);
    expect(history.resolve('.gemini', 'escaped-1')).toMatchObject({ status: 404 });
  });

  it('rejeita symlink de arquivo apontando para fora da pasta da conta', ({ skip }) => {
    const root = mkdtempSync(join(tmpdir(), 'habblaud-gemini-sym-'));
    temps.push(root);
    const geminiDir = join(root, '.gemini');
    const chats = join(geminiDir, 'tmp', 'proj', 'chats');
    mkdirSync(chats, { recursive: true });
    const secretFile = join(root, 'outside-secret.jsonl');
    writeFileSync(secretFile, JSON.stringify({ sessionId: 'sym-escape-1', startTime: new Date().toISOString() }) + '\n');
    symlinkOrSkip(skip, secretFile, join(chats, 'session-sym-escape-1.jsonl'));

    expect(new GeminiIndex(geminiDir).scanAll()).toEqual([]);
    const history = new GeminiHistory({ accounts: () => [{ id: '.gemini', dir: geminiDir }], openAgentOf: () => undefined });
    expect(history.resolve('.gemini', 'sym-escape-1')).toMatchObject({ status: 404 });
  });
});
