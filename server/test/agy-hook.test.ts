// Hook do Antigravity CLI (mod/habblaud-agy/hook.mjs): o payload de cada hook do agy (camelCase, como o agy manda)
// vira um evento de agente externo (POST /api/external/events) da conta "Gemini". As funções puras são testadas
// direto; o hook também roda como processo de verdade contra um servidor HTTP falso, para conferir a saída `{}` (o
// agy lê a saída de todo hook como JSON) e que nada quebra com o Habblaud fora do ar. Payloads sintéticos, no formato
// observado num `agy -p` de verdade (agy 1.5.27). O uso do plano vem do `agy usage` (saída de verdade do agy 1.5.27,
// copiada abaixo), rodado em segundo plano no começo da sessão e no fim do turno, no máximo uma vez a cada 5 min, e
// vai para POST /api/external/usage. Nos testes, o `agy` é um script falso (HABBLAUD_AGY_BIN) e o HOME é temporário.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from './fixtures';

const HOOK = resolve(__dirname, '../../mod/habblaud-agy/hook.mjs');

interface HookModule {
  TOOL: string;
  LABEL: string;
  USAGE_EVERY_MS: number;
  launcherOf(env: NodeJS.ProcessEnv): string | undefined;
  portOf(env: NodeJS.ProcessEnv): number;
  activityOf(toolCall: unknown): Record<string, unknown>;
  toEvent(payload: unknown, env: NodeJS.ProcessEnv): Record<string, unknown> | undefined;
  run(env: NodeJS.ProcessEnv, stdinText: string): Promise<Record<string, unknown> | undefined>;
  parseUsage(text: string): Array<{ windowMinutes: number; usedPercent: number; resetsAt?: number }>;
  usageDue(env: NodeJS.ProcessEnv, now: number): boolean;
  markUsage(env: NodeJS.ProcessEnv, now: number): void;
  refreshUsage(env: NodeJS.ProcessEnv, runAgy?: () => Promise<string | undefined>, now?: number): Promise<Record<string, unknown> | undefined>;
}

/** Saída de verdade do `agy usage` (agy 1.5.27, 10/12/2026): grupo, janela, quanto RESTA e o reinício. */
const AGY_USAGE = [
  'Gemini Models\tWeekly Limit Remaining\t90%\t2026-12-17T02:58:05Z',
  'Gemini Models\tFive Hour Limit Remaining\t66%\t2026-12-10T07:58:05Z',
  'Claude and GPT models\tWeekly Limit Remaining\t50%\t2026-12-17T02:58:58Z',
  'Claude and GPT models\tFive Hour Limit Remaining\t0%\t2026-12-10T07:58:58Z',
  '',
].join('\n');
const GEMINI_WINDOWS = [
  { windowMinutes: 300, usedPercent: 34, resetsAt: Date.parse('2026-12-10T07:58:05Z') },
  { windowMinutes: 10080, usedPercent: 10, resetsAt: Date.parse('2026-12-17T02:58:05Z') },
];

let tmp: ReturnType<typeof tempDir>;
beforeEach(() => {
  tmp = tempDir();
});
afterEach(() => tmp.cleanup());
const hook = (await import(pathToFileURL(HOOK).href)) as HookModule;

const CONV = 'ab12cd34-0000-4000-8000-0000000000b2';
const CWD = 'C:\\Users\\x\\projetos\\loja';
const LAUNCHER = 'ab12cd34-0000-4000-8000-0000000000a1';

/** Payload (sintético) de um hook do agy: os campos comuns mais os do evento. */
function payload(event: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    artifactDirectoryPath: `C:\\Users\\x\\.gemini\\antigravity-cli\\brain\\${CONV}`,
    conversationId: CONV,
    rootConversationId: CONV,
    cwd: CWD,
    hookEventName: event,
    lastUserInput: 'Corrija o teste do login',
    modelName: 'gemini-teste',
    transcriptPath: `C:\\Users\\x\\.gemini\\antigravity-cli\\brain\\${CONV}\\.system_generated\\logs\\transcript_full.jsonl`,
    workspacePaths: [CWD],
    ...over,
  };
}

describe('hook do agy: payload -> evento externo', () => {
  const base = { tool: 'gemini', toolLabel: 'Gemini', session: CONV, cwd: CWD, model: 'gemini-teste' };

  it('SessionStart vira start, na pasta do agy e com o modelo', () => {
    expect(hook.toEvent(payload('SessionStart'), {})).toEqual({ ...base, event: 'start' });
  });

  it('PreInvocation só na primeira chamada do turno (invocationNum 0) vira prompt com a instrução', () => {
    expect(hook.toEvent(payload('PreInvocation', { invocationNum: 0, initialNumSteps: 1 }), {})).toEqual({ ...base, event: 'prompt', text: 'Corrija o teste do login' });
    expect(hook.toEvent(payload('PreInvocation', { invocationNum: 1, initialNumSteps: 3 }), {})).toBeUndefined();
  });

  it('PostToolUse vira activity; o resultado da ferramenta nunca vai junto', () => {
    const ev = hook.toEvent(
      payload('PostToolUse', { stepIdx: 2, error: '', result: 'conteúdo secreto do arquivo', toolCall: { id: 'c1', name: 'read_file', args: { Path: `${CWD}\\nota.txt` } } }),
      {},
    );
    expect(ev).toEqual({ ...base, event: 'activity', toolName: 'Read', input: { file_path: `${CWD}\\nota.txt` } });
    expect(JSON.stringify(ev)).not.toContain('secreto');
  });

  it('Stop vira idle, menos quando o agy vai continuar o turno', () => {
    expect(hook.toEvent(payload('Stop', { executionNum: 0, terminationReason: 'NO_TOOL_CALL', fullyIdle: true, continuationActive: false, error: '' }), {})).toEqual({ ...base, event: 'idle' });
    expect(hook.toEvent(payload('Stop', { continuationActive: true }), {})).toBeUndefined();
  });

  it('agy lançado por uma sessão do Claude Code (um agy -p, que fecha no fim do turno): Stop vira end e o personagem sai', () => {
    const env = { CLAUDE_CODE_SESSION_ID: LAUNCHER };
    expect(hook.toEvent(payload('Stop', { fullyIdle: true, continuationActive: false }), env)).toEqual({ ...base, event: 'end', launchedBy: LAUNCHER });
    expect(hook.toEvent(payload('Stop', { continuationActive: true }), env)).toBeUndefined();
    // O resto do turno continua igual: o personagem trabalha até o fim.
    expect(hook.toEvent(payload('PreInvocation', { invocationNum: 0 }), env)).toMatchObject({ event: 'prompt', launchedBy: LAUNCHER });
  });

  it('com CLAUDE_CODE_SESSION_ID no ambiente (agy lançado por uma sessão do Claude Code), leva launchedBy', () => {
    expect(hook.toEvent(payload('SessionStart'), { CLAUDE_CODE_SESSION_ID: LAUNCHER })).toEqual({ ...base, event: 'start', launchedBy: LAUNCHER });
    expect(hook.launcherOf({ CLAUDE_CODE_SESSION_ID: 'tem espaço' })).toBeUndefined();
  });

  it('subagente do agy (conversationId diferente da raiz): só as atividades, no personagem da raiz', () => {
    const sub = { conversationId: 'sub-1', rootConversationId: CONV };
    expect(hook.toEvent(payload('SessionStart', sub), {})).toBeUndefined();
    expect(hook.toEvent(payload('PreInvocation', { ...sub, invocationNum: 0 }), {})).toBeUndefined();
    expect(hook.toEvent(payload('Stop', sub), {})).toBeUndefined();
    expect(hook.toEvent(payload('PostToolUse', { ...sub, toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } } }), {})).toMatchObject({
      session: CONV,
      event: 'activity',
      toolName: 'Bash',
      input: { command: 'npm test' },
    });
  });

  it('sem cwd, usa a primeira pasta do workspace; textos longos são cortados', () => {
    const ev = hook.toEvent(payload('PreInvocation', { cwd: undefined, invocationNum: 0, lastUserInput: 'x'.repeat(9_000) }), {});
    expect(ev?.cwd).toBe(CWD);
    expect((ev?.text as string).length).toBeLessThanOrEqual(4_000);
  });

  it('o que não é evento do agy é ignorado', () => {
    expect(hook.toEvent(null, {})).toBeUndefined();
    expect(hook.toEvent({ hookEventName: 'SessionStart' }, {})).toBeUndefined();
    expect(hook.toEvent(payload('PreToolUse', { toolCall: { name: 'read_file', args: {} } }), {})).toBeUndefined();
  });
});

describe('hook do agy: atividades', () => {
  it('ferramentas conhecidas viram as do Claude Code; as outras, tipo + nome + detalhe', () => {
    expect(hook.activityOf({ name: 'run_command', args: { CommandLine: 'git status' } })).toEqual({ toolName: 'Bash', input: { command: 'git status' } });
    expect(hook.activityOf({ name: 'grep_search', args: { Query: 'login' } })).toEqual({ kind: 'search', text: 'grep_search', detail: 'login' });
    expect(hook.activityOf({ name: 'invoke_subagent', args: {} })).toEqual({ kind: 'delegate', text: 'invoke_subagent' });
    expect(hook.activityOf({ name: 'browser_open', args: { Url: 'https://x' } })).toMatchObject({ kind: 'browser' });
    expect(hook.activityOf({ name: 'read_url_content', args: { Url: 'https://x' } })).toMatchObject({ kind: 'web', detail: 'https://x' });
    expect(hook.activityOf({ name: 'write_to_file', args: { TargetFile: 'a.ts' } })).toMatchObject({ kind: 'write', detail: 'a.ts' });
    expect(hook.activityOf({ name: 'replace_file_content', args: {} })).toMatchObject({ kind: 'edit' });
    expect(hook.activityOf({ name: 'send_message', args: {} })).toMatchObject({ kind: 'communicate' });
    expect(hook.activityOf({ name: 'algo_novo', args: {} })).toEqual({ kind: 'other', text: 'algo_novo' });
  });

  it('porta: HABBLAUD_PORT válida, senão 4747', () => {
    expect(hook.portOf({ HABBLAUD_PORT: '5000' })).toBe(5000);
    expect(hook.portOf({ HABBLAUD_PORT: 'abc' })).toBe(4747);
    expect(hook.portOf({})).toBe(4747);
  });
});

// --- o hook como processo -------------------------------------------------------------------------------------------

interface HookRun {
  code: number | null;
  stdout: string;
}

let server: http.Server | undefined;
afterEach(async () => {
  await new Promise<void>((ok) => (server ? server.close(() => ok()) : ok()));
  server = undefined;
});

/** Servidor falso do Habblaud: guarda o que chega em POST /api/external/events. */
async function fakeHabblaud(): Promise<{ port: number; bodies: Array<{ path: string; body: Record<string, unknown> }> }> {
  const bodies: Array<{ path: string; body: Record<string, unknown> }> = [];
  server = http.createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8').on('data', (c: string) => (raw += c));
    req.on('end', () => {
      bodies.push({ path: `${req.method} ${req.url}`, body: JSON.parse(raw) as Record<string, unknown> });
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
    });
  });
  await new Promise<void>((ok) => server!.listen(0, '127.0.0.1', ok));
  return { port: (server.address() as AddressInfo).port, bodies };
}

async function deadPort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((ok) => s.close(() => ok()));
  return port;
}

/** `agy` falso: responde `agy usage` com a saída de verdade. */
function fakeAgy(): string {
  const bin = join(tmp.dir, 'agy-falso.sh');
  writeFileSync(bin, `#!/bin/sh\n[ "$1" = usage ] || exit 3\ncat <<'EOF'\n${AGY_USAGE}EOF\n`);
  chmodSync(bin, 0o755);
  return bin;
}

async function waitFor(check: () => boolean, ms = 8_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (check()) return true;
    await new Promise((ok) => setTimeout(ok, 50));
  }
  return check();
}

/** Roda o hook com HOME temporário e, salvo indicação, um `agy` que não existe (o uso em segundo plano não acha nada). */
function runHook(stdin: string, env: NodeJS.ProcessEnv, args: string[] = []): Promise<HookRun> {
  return new Promise((ok, fail) => {
    const child = spawn(process.execPath, [HOOK, ...args], {
      env: { PATH: process.env.PATH, HOME: tmp.dir, HABBLAUD_AGY_BIN: join(tmp.dir, 'sem-agy'), ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (c: string) => (stdout += c));
    const kill = setTimeout(() => child.kill('SIGKILL'), 15_000);
    child.on('error', fail);
    child.on('close', (code) => {
      clearTimeout(kill);
      ok({ code, stdout });
    });
    child.stdin.end(stdin);
  });
}

describe('hook do agy como processo', () => {
  it('manda o evento ao Habblaud e responde {} ao agy', async () => {
    const h = await fakeHabblaud();
    const r = await runHook(JSON.stringify(payload('SessionStart')), { HABBLAUD_PORT: String(h.port), CLAUDE_CODE_SESSION_ID: LAUNCHER });
    expect(r).toEqual({ code: 0, stdout: '{}' });
    expect(h.bodies).toEqual([{ path: 'POST /api/external/events', body: { tool: 'gemini', toolLabel: 'Gemini', session: CONV, cwd: CWD, model: 'gemini-teste', event: 'start', launchedBy: LAUNCHER } }]);
  });

  it('evento ignorado: não chama o Habblaud e responde {}', async () => {
    const h = await fakeHabblaud();
    const r = await runHook(JSON.stringify(payload('PreInvocation', { invocationNum: 2 })), { HABBLAUD_PORT: String(h.port) });
    expect(r).toEqual({ code: 0, stdout: '{}' });
    expect(h.bodies).toEqual([]);
  });

  it('Habblaud fora do ar ou stdin inválido: sai com 0 e responde {}', async () => {
    const port = await deadPort();
    expect(await runHook(JSON.stringify(payload('SessionStart')), { HABBLAUD_PORT: String(port) })).toEqual({ code: 0, stdout: '{}' });
    expect(await runHook('não é json', { HABBLAUD_PORT: String(port) })).toEqual({ code: 0, stdout: '{}' });
  });
});

describe('hook do agy: uso do plano (agy usage)', () => {
  it('lê as janelas dos modelos Gemini: o agy diz quanto RESTA, o Habblaud mostra quanto foi usado', () => {
    expect(hook.parseUsage(AGY_USAGE)).toEqual(GEMINI_WINDOWS);
    expect(hook.parseUsage('')).toEqual([]);
    expect(hook.parseUsage('Error: not logged in')).toEqual([]);
  });

  it('no máximo uma leitura a cada USAGE_EVERY_MS (a marca fica em ~/.habblaud)', () => {
    const env = { HOME: tmp.dir };
    const t = 1_800_000_000_000;
    expect(hook.usageDue(env, t)).toBe(true);
    hook.markUsage(env, t);
    expect(hook.usageDue(env, t + 60_000)).toBe(false);
    expect(hook.usageDue(env, t + hook.USAGE_EVERY_MS)).toBe(true);
  });

  it('refreshUsage manda as janelas para POST /api/external/usage; sem números, não manda nada', async () => {
    const h = await fakeHabblaud();
    const env = { HOME: tmp.dir, HABBLAUD_PORT: String(h.port) };
    const body = { tool: 'gemini', toolLabel: 'Gemini', windows: GEMINI_WINDOWS, fetchedAt: 1_800_000_000_000 };
    expect(await hook.refreshUsage(env, async () => AGY_USAGE, 1_800_000_000_000)).toEqual(body);
    expect(h.bodies).toEqual([{ path: 'POST /api/external/usage', body }]);
    expect(await hook.refreshUsage(env, async () => undefined)).toBeUndefined();
    expect(await hook.refreshUsage(env, async () => 'Error: not logged in')).toBeUndefined();
    expect(h.bodies).toHaveLength(1);
  });

  it('`hook.mjs --usage` (à mão) roda o agy usage e manda as janelas', async () => {
    const h = await fakeHabblaud();
    const r = await runHook('', { HABBLAUD_PORT: String(h.port), HABBLAUD_AGY_BIN: fakeAgy() }, ['--usage']);
    expect(r.code).toBe(0);
    expect(h.bodies.map((b) => [b.path, b.body.windows])).toEqual([['POST /api/external/usage', GEMINI_WINDOWS]]);
  });

  it('o começo da sessão dispara a leitura em segundo plano, se estiver na hora; senão, não', async () => {
    const h = await fakeHabblaud();
    const env = { HABBLAUD_PORT: String(h.port), HABBLAUD_AGY_BIN: fakeAgy() };
    expect(await runHook(JSON.stringify(payload('SessionStart')), env)).toEqual({ code: 0, stdout: '{}' });
    expect(await waitFor(() => h.bodies.some((b) => b.path === 'POST /api/external/usage'))).toBe(true);
    expect(existsSync(join(tmp.dir, '.habblaud', 'agy-usage.stamp'))).toBe(true);

    // Logo depois (marca recente): o fim do turno não lê de novo.
    h.bodies.length = 0;
    expect(await runHook(JSON.stringify(payload('Stop', { continuationActive: false })), env)).toEqual({ code: 0, stdout: '{}' });
    await new Promise((ok) => setTimeout(ok, 1_000));
    expect(h.bodies.map((b) => b.path)).toEqual(['POST /api/external/events']);
  });

  it('o fim de um agy lançado por uma sessão do Claude Code (end) também dispara a leitura', async () => {
    const h = await fakeHabblaud();
    const env = { HABBLAUD_PORT: String(h.port), HABBLAUD_AGY_BIN: fakeAgy(), CLAUDE_CODE_SESSION_ID: LAUNCHER };
    expect(await runHook(JSON.stringify(payload('Stop', { continuationActive: false })), env)).toEqual({ code: 0, stdout: '{}' });
    expect(h.bodies[0]).toMatchObject({ path: 'POST /api/external/events', body: { event: 'end', launchedBy: LAUNCHER } });
    expect(await waitFor(() => h.bodies.some((b) => b.path === 'POST /api/external/usage'))).toBe(true);
  });
});
