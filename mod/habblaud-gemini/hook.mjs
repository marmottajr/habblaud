#!/usr/bin/env node
// Hook do Habblaud para o Gemini CLI (~/.gemini/settings.json) e o Google Antigravity (~/.gemini/config/hooks.json):
// mostra no escritório ao vivo o que as sessões estão fazendo, sem interferir em permissões nem atrasar a sessão.
//
// `npm run gemini:install` acrescenta o comando:
//   node "<caminho do Habblaud>/mod/habblaud-gemini/hook.mjs"
//
// Porta: ~/.habblaud/gemini-hook.json ({port}); reserva: HABBLAUD_PORT ou 4747.
//
// Regras: Node puro (22+), só `node:*`, sem dependências; nunca trava nem quebra a sessão: todo erro = imprime "{}"
// no stdout e sai com 0 (tanto o Gemini CLI quanto o Antigravity esperam JSON válido no stdout; logs só no stderr).
// Só fala com 127.0.0.1. HABBLAUD_HOOK_DEBUG=1 escreve o diagnóstico no stderr.
import { readFileSync, realpathSync } from 'node:fs';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 4747;
export const CONFIG_FILE = 'gemini-hook.json';
/** Eventos aceitos (Gemini CLI + Google Antigravity). */
export const OBSERVED = new Set([
  'SessionStart',
  'SessionEnd',
  'BeforeAgent',
  'AfterAgent',
  'BeforeTool',
  'AfterTool',
  'Notification',
  'PreInvocation',
  'PostInvocation',
  'PreToolUse',
  'PostToolUse',
  'Stop',
]);
const EVENT_TIMEOUT_MS = 1_500;
const SHORT_TIMEOUT_MS = 600;
const STDIN_TIMEOUT_MS = 5_000;
const MAX_STDIN = 8 * 1024 * 1024;
const MAX_STRING = 8_000;
const MAX_BODY = 200_000;
const NONCE_HEADER = 'x-habblaud-nonce';
const PROOF_HEADER = 'x-habblaud-proof';

function hookKey(env) {
  try {
    const key = readFileSync(join(env.HOME || homedir(), '.habblaud', 'codex-hook.key'));
    return key.length === 32 ? key : undefined;
  } catch { return undefined; }
}

function proof(key, role, nonce) {
  return createHmac('sha256', key).update(`${role}:${nonce}`).digest('hex');
}

const debug = process.env.HABBLAUD_HOOK_DEBUG === '1' ? (msg) => process.stderr.write(`[habblaud-gemini] ${msg}\n`) : () => {};

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const validPort = (p) => Number.isInteger(p) && p > 0 && p < 65_536;

function expandHome(p, home) {
  const abs = resolve(p.trim().replace(/^~(?=[\\/]|$)/, home).replace(/\$\{HOME\}|\$HOME\b/g, home));
  return abs.length > 1 ? abs.replace(/[\\/]+$/, '') : abs;
}

/** Porta: ~/.habblaud/gemini-hook.json ({port}); sem porta, HABBLAUD_PORT; senão 4747. */
export function readConfig(env = process.env) {
  const home = env.HOME || homedir();
  let file;
  try {
    file = JSON.parse(readFileSync(join(home, '.habblaud', CONFIG_FILE), 'utf8'));
  } catch {
    file = undefined;
  }
  const f = isObject(file) ? file : {};
  const filePort = Number(f.port);
  const envPort = Number.parseInt(env.HABBLAUD_PORT ?? '', 10);
  return {
    port: validPort(filePort) ? filePort : validPort(envPort) ? envPort : DEFAULT_PORT,
  };
}

/**
 * Pasta do Gemini da sessão: GEMINI_CLI_HOME, senão deduzida de transcript_path/transcriptPath, senão ~/.gemini.
 */
export function geminiHomeOf(env, input) {
  const home = env.HOME || homedir();
  const fromEnv = typeof env.GEMINI_CLI_HOME === 'string' ? env.GEMINI_CLI_HOME.trim() : '';
  if (fromEnv) return expandHome(fromEnv, home);
  const t = typeof input?.transcript_path === 'string' ? input.transcript_path : typeof input?.transcriptPath === 'string' ? input.transcriptPath : '';
  const m =
    /^(.+)[\\/]tmp[\\/][^\\/]+[\\/]chats[\\/][^\\/]+$/.exec(t) ??
    /^(.+)[\\/]antigravity(?:-(?:acp|cli|ide))?[\\/]brain[\\/][^\\/]+/.exec(t) ??
    /^(.+)[\\/]brain[\\/][^\\/]+/.exec(t);
  if (m && isAbsolute(m[1])) return expandHome(m[1], home);
  return join(home, '.gemini');
}

export function accountOf(geminiHome) {
  return basename(geminiHome) || geminiHome;
}

export function trimInput(v, max = MAX_STRING, depth = 0) {
  if (typeof v === 'string') return v.length > max ? v.slice(0, max) : v;
  if (depth > 8 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => trimInput(x, max, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = trimInput(x, max, depth + 1);
  return out;
}

function fitted(v, size) {
  let out = v;
  for (const max of [MAX_STRING, 1_000, 200]) {
    out = trimInput(v, max);
    if (size(out) <= MAX_BODY) break;
  }
  return out;
}

export function eventBody(input, account, geminiHome) {
  const body = { account, geminiHome, event: input };
  body.event = fitted(input, (event) => JSON.stringify({ ...body, event }).length);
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

async function call(base, path, body, timeoutMs, key) {
  try {
    const headers = { 'Content-Type': 'application/json' };
    const nonce = key ? `${Date.now()}.${randomBytes(16).toString('hex')}` : undefined;
    if (nonce) {
      headers[NONCE_HEADER] = nonce;
      headers[PROOF_HEADER] = proof(key, 'hook', nonce);
    }
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (key && nonce) {
      const answer = res.headers.get(PROOF_HEADER);
      if (!answer || !/^[0-9a-f]{64}$/.test(answer) || !timingSafeEqual(Buffer.from(answer, 'hex'), Buffer.from(proof(key, 'server', nonce), 'hex'))) return null;
    }
    return { status: res.status, json };
  } catch (err) {
    debug(`POST ${path}: ${err?.name ?? 'erro'} ${err?.message ?? ''}`);
    return null;
  }
}

/** Manda o evento ao Habblaud local. Sempre devolve `{}` para o stdout (contrato de hooks do Gemini/Antigravity). */
export async function run(env = process.env, stdinText) {
  try {
    const raw = stdinText ?? (await readStdin());
    if (!raw) return {};
    let input;
    try {
      input = JSON.parse(raw);
    } catch {
      return {};
    }
    if (!isObject(input)) return {};
    const event = typeof input.hook_event_name === 'string' ? input.hook_event_name : typeof input.hookEventName === 'string' ? input.hookEventName : '';
    const sessionId = typeof input.session_id === 'string' ? input.session_id : typeof input.conversationId === 'string' ? input.conversationId : '';
    if (!event || !sessionId || !OBSERVED.has(event)) return {};

    const cfg = readConfig(env);
    const geminiHome = geminiHomeOf(env, input);
    const account = accountOf(geminiHome);
    const base = `http://127.0.0.1:${cfg.port}`;
    const timeout = event === 'SessionEnd' || event === 'Stop' ? SHORT_TIMEOUT_MS : EVENT_TIMEOUT_MS;
    const sent = await call(base, '/api/gemini/events', eventBody(input, account, geminiHome), timeout, hookKey(env));
    debug(`${event}: ${sent ? `${sent.status} ${JSON.stringify(sent.json ?? null)}` : 'Habblaud fora do ar'}`);
    return {};
  } catch (err) {
    debug(`erro: ${err?.message ?? err}`);
    return {};
  }
}

export async function main() {
  setTimeout(() => process.exit(0), 5_000).unref();
  const out = await run();
  const finish = () => setTimeout(() => process.exit(0), 1_000).unref();
  process.stdout.write(`${JSON.stringify(out ?? {})}\n`, finish);
}

function isMain() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) main().catch(() => process.exit(0));
