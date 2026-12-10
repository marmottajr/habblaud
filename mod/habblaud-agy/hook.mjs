#!/usr/bin/env node
// Hook do Habblaud para o Antigravity CLI (`agy`, o Gemini do Google): mostra no escritório o que as sessões do agy
// fazem, como agente externo da conta "Gemini" (POST /api/external/events, server/sources/external/source.ts).
//
// Instalação: no hooks.json global do agy (%USERPROFILE%\.gemini\config\hooks.json; o de um projeto fica em
// <projeto>\.agents\hooks.json), um hook nomeado com os quatro eventos abaixo, cada um rodando
//
//   node "C:/caminho/do/habblaud-agy/hook.mjs"
//
// (o modelo está em mod/habblaud-agy/README.md). Cada evento do agy e o que vira:
//   SessionStart                    start     (a pasta é o `cwd`; sem ele, a primeira de `workspacePaths`)
//   PreInvocation, invocationNum 0  prompt    (a instrução, `lastUserInput`); as chamadas seguintes do turno, nada
//   PostToolUse                     activity  (o nome e os argumentos da ferramenta; o resultado nunca vai)
//   Stop                            idle      (menos com `continuationActive`: o agy vai continuar o turno)
// A sessão é a conversa raiz (`rootConversationId`): de um subagente do agy só vão as atividades, no personagem da
// raiz. O agy não tem evento de fim de sessão: o personagem sai pelo prazo dos agentes externos
// (HABBLAUD_EXTERNAL_TTL, padrão 30 min sem eventos).
//
// Se o agy foi lançado por uma sessão do Claude Code, ele (e o hook) herda CLAUDE_CODE_SESSION_ID: vai como
// `launchedBy`, e o Habblaud põe o personagem na sala dessa sessão, não na da pasta.
//
// Sem PreToolUse, de propósito: nesse evento o agy lê a saída do hook como decisão de permissão (no agy 1.5.27 um
// `{}` foi lido como recusa e a ferramenta não rodou), e este hook nunca decide permissão.
//
// Regras: Node puro, só `node:*`, sem dependências. Responde sempre `{}` no stdout (o agy lê a saída de todo hook como
// JSON) e sai com 0, com o Habblaud fora do ar ou com qualquer erro. Só fala com 127.0.0.1 (porta HABBLAUD_PORT ou
// 4747), com prazo curto: o agy espera o hook terminar.
import { realpathSync } from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

/** A ferramenta (vira o id da conta) e o nome exibido. */
export const TOOL = 'gemini';
export const LABEL = 'Gemini';
export const DEFAULT_PORT = 4747;
const POST_TIMEOUT_MS = 1_500;
const STDIN_TIMEOUT_MS = 2_000;
const MAX_STDIN = 4 * 1024 * 1024;
/** Limites do POST /api/external/events (server/external/http.ts). */
const MAX_TEXT = 4_000;
const MAX_MODEL = 100;
const MAX_ID = 200;
const MAX_TOOL_NAME = 100;

/** Argumentos que viram o detalhe da atividade, na ordem de preferência. */
const DETAIL_KEYS = ['Path', 'AbsolutePath', 'TargetFile', 'File', 'DirectoryPath', 'SearchPath', 'Query', 'Pattern', 'Url', 'CommandLine'];
/** Tipo da atividade pelo nome da ferramenta do agy; a primeira que casar vale. */
const KINDS = [
  [/browser/, 'browser'],
  [/web|url|fetch/, 'web'],
  [/subagent/, 'delegate'],
  [/message/, 'communicate'],
  [/grep|search|find|list/, 'search'],
  [/write|create/, 'write'],
  [/edit|replace|patch/, 'edit'],
  [/command|shell|terminal/, 'run'],
  [/read|view/, 'read'],
];

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const cut = (s, max) => (s.length > max ? s.slice(0, max) : s);

/** A sessão do Claude Code que lançou o agy (CLAUDE_CODE_SESSION_ID herdado); undefined = ausente ou estranho. */
export function launcherOf(env = process.env) {
  const id = typeof env.CLAUDE_CODE_SESSION_ID === 'string' ? env.CLAUDE_CODE_SESSION_ID.trim() : '';
  return /^[\w.-]{1,200}$/.test(id) ? id : undefined;
}

/** Porta do Habblaud: HABBLAUD_PORT, se válida; senão 4747. */
export function portOf(env = process.env) {
  const p = Number(env.HABBLAUD_PORT);
  return Number.isInteger(p) && p > 0 && p < 65_536 ? p : DEFAULT_PORT;
}

/**
 * A atividade de uma chamada de ferramenta do agy (`toolCall` {name, args}). Ler arquivo e rodar comando viram as
 * ferramentas do Claude Code (Read, Bash), que o Habblaud já descreve; as outras, tipo + nome + detalhe.
 */
export function activityOf(toolCall) {
  const name = isObject(toolCall) ? str(toolCall.name) : undefined;
  if (!name) return undefined;
  const args = isObject(toolCall.args) ? toolCall.args : {};
  const path = str(args.Path) ?? str(args.AbsolutePath);
  if ((name === 'read_file' || name === 'view_file') && path) return { toolName: 'Read', input: { file_path: cut(path, MAX_TEXT) } };
  const command = str(args.CommandLine);
  if (name === 'run_command' && command) return { toolName: 'Bash', input: { command: cut(command, MAX_TEXT) } };
  const kind = KINDS.find(([re]) => re.test(name))?.[1] ?? 'other';
  const out = { kind, text: cut(name, MAX_TOOL_NAME) };
  for (const key of DETAIL_KEYS) {
    const detail = str(args[key]);
    if (detail) {
      out.detail = cut(detail, MAX_TEXT);
      break;
    }
  }
  return out;
}

/** O evento externo de um payload de hook do agy; undefined = nada a mandar. */
export function toEvent(payload, env = process.env) {
  if (!isObject(payload)) return undefined;
  const hookEvent = str(payload.hookEventName);
  const conversation = str(payload.conversationId);
  if (!hookEvent || !conversation || conversation.length > MAX_ID) return undefined;
  const root = str(payload.rootConversationId) ?? conversation;
  if (root.length > MAX_ID) return undefined;
  const subagent = root !== conversation;

  let fields;
  switch (hookEvent) {
    case 'SessionStart':
      if (subagent) return undefined;
      fields = { event: 'start' };
      break;
    case 'PreInvocation': {
      if (subagent || payload.invocationNum !== 0) return undefined;
      const text = str(payload.lastUserInput);
      fields = text ? { event: 'prompt', text: cut(text, MAX_TEXT) } : { event: 'prompt' };
      break;
    }
    case 'PostToolUse': {
      const activity = activityOf(payload.toolCall);
      if (!activity) return undefined;
      fields = { event: 'activity', ...activity };
      break;
    }
    case 'Stop':
      if (subagent || payload.continuationActive === true) return undefined;
      fields = { event: 'idle' };
      break;
    default:
      return undefined;
  }

  const body = { tool: TOOL, toolLabel: LABEL, session: root };
  const cwd = str(payload.cwd) ?? (Array.isArray(payload.workspacePaths) ? str(payload.workspacePaths[0]) : undefined);
  if (cwd) body.cwd = cwd;
  const model = str(payload.modelName);
  if (model) body.model = cut(model, MAX_MODEL);
  Object.assign(body, fields);
  const launchedBy = launcherOf(env);
  if (launchedBy) body.launchedBy = launchedBy;
  return body;
}

function readStdin() {
  return new Promise((ok) => {
    const chunks = [];
    let size = 0;
    const finish = (text) => {
      clearTimeout(timer);
      ok(text);
    };
    const timer = setTimeout(() => finish(undefined), STDIN_TIMEOUT_MS);
    process.stdin.on('data', (c) => {
      size += c.length;
      if (size > MAX_STDIN) return finish(undefined);
      chunks.push(c);
    });
    process.stdin.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => finish(undefined));
  });
}

/** POST ao Habblaud local; nunca rejeita (fora do ar, recusa ou tempo esgotado = segue sem nada). */
function post(port, path, body) {
  return new Promise((ok) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request(
      { host: '127.0.0.1', port, path, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': data.length }, timeout: POST_TIMEOUT_MS },
      (res) => {
        res.resume();
        res.on('end', () => ok(res.statusCode));
        res.on('error', () => ok(undefined));
      },
    );
    req.on('timeout', () => req.destroy());
    req.on('error', () => ok(undefined));
    req.end(data);
  });
}

/** Lê o payload, manda o evento (se houver) e devolve o corpo mandado; nunca rejeita. */
export async function run(env = process.env, stdinText) {
  try {
    const raw = stdinText ?? (await readStdin());
    if (!raw) return undefined;
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      return undefined;
    }
    const body = toEvent(payload, env);
    if (!body) return undefined;
    await post(portOf(env), '/api/external/events', body);
    return body;
  } catch {
    return undefined;
  }
}

function isMain() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  await run();
  // stdin que não fechou no prazo não pode segurar o processo (o agy espera o hook terminar).
  process.stdin.destroy();
  process.stdout.write('{}');
  process.exitCode = 0;
}
