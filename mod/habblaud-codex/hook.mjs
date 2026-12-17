#!/usr/bin/env node
// Hook do Habblaud para o OpenAI Codex (CLI `codex` e o app desktop, que gravam no mesmo CODEX_HOME): mostra no
// escritório o que as sessões do Codex fazem e deixa aprovar ou recusar pelo escritório os pedidos de aprovação
// (PermissionRequest). `npm run codex:install` acrescenta em <CODEX_HOME>/hooks.json, no FIM da lista de cada evento,
// um grupo que roda:
//
//   node "/caminho/do/habblaud/mod/habblaud-codex/hook.mjs"
//
// O comando nunca leva opções: o Codex guarda a confiança de cada hook (aprovada por você em /hooks) num hash que
// inclui o comando. Porta e espera ficam em ~/.habblaud/codex-hook.json ({port, permissionTimeoutS}, gravado pelo
// instalador); HABBLAUD_PORT vale como reserva (o ambiente do hook é o do processo que subiu o daemon do Codex, então
// variáveis exportadas no seu shell nem sempre chegam aqui).
//
// O hook:
// 1. lê do stdin o JSON do evento (session_id, hook_event_name, cwd, transcript_path...);
// 2. manda o evento, com os textos cortados, para POST http://127.0.0.1:<porta>/api/codex/events (prazo curto), com
//    a conta (basename do CODEX_HOME, como o servidor calcula) e o caminho do CODEX_HOME. Se o Codex foi lançado por
//    uma sessão do Claude Code (um `codex exec` rodado por ela), o processo herda CLAUDE_CODE_SESSION_ID: vai junto
//    como `launchedBy`, e o Habblaud põe o Codex na sala dessa sessão;
// 3. só no PermissionRequest: registra o pedido em POST /api/permissions (provider "codex") e espera a decisão em
//    GET /api/permissions/:id/wait até a espera do arquivo (padrão 25 s, entre 5 e 120). Aprovado: imprime a decisão
//    allow; recusado: deny com o motivo. Qualquer outra coisa ("responder no terminal", tempo esgotado, Habblaud fora
//    do ar ou sem página aberta): sai sem imprimir nada e o Codex segue a aprovação normal. Atenção: o Codex só mostra
//    a aprovação no terminal DEPOIS que o hook termina (enquanto isso, o terminal mostra o statusMessage do hook).
//
// Prova (a porta não basta: com o Habblaud parado, qualquer processo pode ocupá-la): o hook lê a chave local em
// ~/.habblaud/codex-hook.key (32 bytes; o servidor cria, e no Docker o docker:up cria no host). Cada chamada leva um
// nonce novo (`<epoch ms>.<16 bytes hex>`, x-habblaud-nonce) e a prova HMAC-SHA256(chave, "hook:<nonce>")
// (x-habblaud-proof); o Habblaud desta máquina responde com HMAC-SHA256(chave, "server:<nonce>"). Só vale um 201 ou
// uma decisão cuja resposta traga essa prova, e o pedido só é registrado se a resposta do evento também a trouxe. Sem
// chave (ou ilegível) os eventos vão sem prova e o PermissionRequest sai sem decidir: o pedido segue no terminal.
//
// Regras: Node puro (22+), só `node:*`, sem dependências; nunca trava nem quebra a sessão: todo erro = sair com 0 e
// sem saída (nunca com 2, que no Codex recusa o pedido). Nunca imprime updatedInput, updatedPermissions nem interrupt
// (o Codex não os aceita: o hook "falha" sem decidir). Nos eventos de observação, nada vai para o stdout (no
// UserPromptSubmit e no SessionStart ele viraria contexto do modelo). Só fala com 127.0.0.1.
// HABBLAUD_HOOK_DEBUG=1 escreve o que acontece no stderr.
//
// Uso do plano: os rollouts só trazem o uso de quando a sessão gravou (um `codex exec --ephemeral` nem grava), então no
// SessionStart, no Stop e no SessionEnd (o `codex exec` não manda Stop: o fim dele é o SessionEnd), se o Habblaud
// respondeu ao evento, o hook lança em segundo plano (e sai na hora) outro processo deste arquivo com
// `--usage <CODEX_HOME>`. Ele abre `codex app-server` (com esse CODEX_HOME), pergunta
// `account/rateLimits/read` (não roda modelo nenhum) e manda o uso, no formato `rate_limits` dos rollouts, para
// POST /api/codex/usage, com a mesma prova. O binário: HABBLAUD_CODEX_BIN; no Windows, o codex.exe da extensão do
// VS Code de versão mais nova; senão `codex` do PATH. Cada leitura abre um node e um app-server (até 20 s), então vale
// no máximo uma a cada 5 min por conta: a marca da última fica em ~/.habblaud/codex-usage/, uma por CODEX_HOME (nada
// se escreve na pasta do Codex), e só os eventos da sessão principal leem (os de um subagente trazem agent_id).
import { spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_PORT = 4747;
/** Espera padrão por uma decisão no escritório (segundos). */
export const DEFAULT_WAIT_S = 25;
export const MIN_WAIT_S = 5;
export const MAX_WAIT_S = 120;
/** Arquivo de configuração, em ~/.habblaud (o instalador grava). */
export const CONFIG_FILE = 'codex-hook.json';
/** Chave local do hook, em ~/.habblaud (a mesma de server/codex/key.ts: 32 bytes brutos). */
export const KEY_FILE = 'codex-hook.key';
export const NONCE_HEADER = 'x-habblaud-nonce';
export const PROOF_HEADER = 'x-habblaud-proof';
const KEY_BYTES = 32;
/** Eventos mandados ao Habblaud (o PermissionRequest também, antes de registrar o pedido). */
export const OBSERVED = new Set(['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SubagentStart', 'SubagentStop', 'PermissionRequest']);
/** Prazo do envio de um evento: o Habblaud responde na hora (e o hook não pode atrasar o Codex). */
const EVENT_TIMEOUT_MS = 1_500;
/** O SessionEnd tem só 1 s no Codex (e roda sempre em primeiro plano). */
const SESSION_END_TIMEOUT_MS = 600;
/** Registrar o pedido: se o Habblaud não responder nisso, ele está fora do ar (ou travado). */
const REGISTER_TIMEOUT_MS = 2_000;
/** Espera máxima de cada long-poll (o servidor responde "pending" e o hook pergunta de novo). */
const POLL_S = 25;
const STDIN_TIMEOUT_MS = 5_000;
const MAX_STDIN = 8 * 1024 * 1024;
/** Textos do evento e dos argumentos mandados ao Habblaud (o servidor só mostra prévias). */
const MAX_STRING = 8_000;
/** Corpo do pedido (o servidor recusa acima de 256 KB). */
const MAX_BODY = 200_000;
/**
 * Eventos depois dos quais o uso do plano é relido no próprio Codex: começo de sessão, fim de turno e fim de sessão (o
 * `codex exec` não manda Stop; no SessionEnd a leitura, de uns 0,5 s, chega antes de ele fechar).
 */
export const USAGE_EVENTS = new Set(['SessionStart', 'Stop', 'SessionEnd']);
/** Prazo da leitura no app-server do Codex (abrir, initialize e account/rateLimits/read). */
const USAGE_TIMEOUT_MS = 20_000;
/** Intervalo mínimo entre duas leituras do uso da mesma conta (CODEX_HOME), em todas as sessões dela. */
export const USAGE_EVERY_MS = 5 * 60_000;
/** Pasta, em ~/.habblaud, das marcas da última leitura do uso (uma por CODEX_HOME). */
const USAGE_STAMP_DIR = 'codex-usage';

const debug = process.env.HABBLAUD_HOOK_DEBUG === '1' ? (msg) => process.stderr.write(`[habblaud-codex] ${msg}\n`) : () => {};

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const validPort = (p) => Number.isInteger(p) && p > 0 && p < 65_536;

/** Caminho absoluto, com `~`/`$HOME` expandidos e sem barra final (como o servidor normaliza as pastas das contas). */
function expandHome(p, home) {
  const abs = resolve(p.trim().replace(/^~(?=[\\/]|$)/, home).replace(/\$\{HOME\}|\$HOME\b/g, home));
  return abs.length > 1 ? abs.replace(/[\\/]+$/, '') : abs;
}

/**
 * Porta e espera: ~/.habblaud/codex-hook.json ({port, permissionTimeoutS}); sem porta no arquivo, HABBLAUD_PORT;
 * senão os padrões. Arquivo ausente ou ilegível = padrões.
 */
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
  const wait = Number(f.permissionTimeoutS);
  return {
    port: validPort(filePort) ? filePort : validPort(envPort) ? envPort : DEFAULT_PORT,
    waitMs: (Number.isFinite(wait) && wait > 0 ? Math.min(MAX_WAIT_S, Math.max(MIN_WAIT_S, wait)) : DEFAULT_WAIT_S) * 1_000,
  };
}

/** A chave local do hook (~/.habblaud/codex-hook.key), só se tiver exatamente 32 bytes; undefined = ausente ou ilegível. */
export function readKey(env = process.env) {
  try {
    const key = readFileSync(join(env.HOME || homedir(), '.habblaud', KEY_FILE));
    return key.length === KEY_BYTES ? key : undefined;
  } catch {
    return undefined;
  }
}

/** HMAC-SHA256(chave, `${role}:${nonce}`) em hex, como o keyProof do servidor (server/codex/key.ts). */
export function keyProof(key, role, nonce) {
  return createHmac('sha256', key).update(`${role}:${nonce}`).digest('hex');
}

/** A resposta prova que veio do Habblaud desta máquina: `header` = a prova do servidor para o nonce desta chamada. */
export function provesServer(key, nonce, header) {
  if (typeof header !== 'string' || !/^[0-9a-f]{64}$/.test(header)) return false;
  return timingSafeEqual(Buffer.from(header, 'hex'), Buffer.from(keyProof(key, 'server', nonce), 'hex'));
}

/**
 * CODEX_HOME da sessão: a variável, se veio; senão a pasta acima de sessions/AAAA/MM/DD/ (ou de archived_sessions/)
 * no transcript_path; senão ~/.codex.
 */
export function codexHomeOf(env, input) {
  const home = env.HOME || homedir();
  const fromEnv = typeof env.CODEX_HOME === 'string' ? env.CODEX_HOME.trim() : '';
  if (fromEnv) return expandHome(fromEnv, home);
  const t = typeof input?.transcript_path === 'string' ? input.transcript_path : '';
  const m = /^(.+)[\\/]sessions[\\/]\d{4}[\\/]\d{2}[\\/]\d{2}[\\/][^\\/]+$/.exec(t) ?? /^(.+)[\\/]archived_sessions[\\/][^\\/]+$/.exec(t);
  if (m && isAbsolute(m[1])) return expandHome(m[1], home);
  return join(home, '.codex');
}

/** Id da conta = basename do CODEX_HOME (como o servidor dá ids às contas; colisões ele resolve pelo caminho). */
export function accountOf(codexHome) {
  return basename(codexHome) || codexHome;
}

/** Corta textos longos (saída de comando, patch enorme...). */
export function trimInput(v, max = MAX_STRING, depth = 0) {
  if (typeof v === 'string') return v.length > max ? v.slice(0, max) : v;
  if (depth > 8 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => trimInput(x, max, depth + 1));
  const out = {};
  for (const [k, x] of Object.entries(v)) out[k] = trimInput(x, max, depth + 1);
  return out;
}

/** O valor com os textos cortados; se ainda ficar grande demais no corpo, corta mais curto. */
function fitted(v, size) {
  let out = v;
  for (const max of [MAX_STRING, 1_000, 200]) {
    out = trimInput(v, max);
    if (size(out) <= MAX_BODY) break;
  }
  return out;
}

/** Sessão do Claude Code que lançou este Codex (CLAUDE_CODE_SESSION_ID herdado), só se for um id plausível. */
export function launcherOf(env = process.env) {
  const id = typeof env.CLAUDE_CODE_SESSION_ID === 'string' ? env.CLAUDE_CODE_SESSION_ID.trim() : '';
  return /^[\w.-]{1,200}$/.test(id) ? id : undefined;
}

/** Corpo de POST /api/codex/events: o stdin do hook inteiro, com os textos cortados (e quem lançou, se houver). */
export function eventBody(input, account, codexHome, launchedBy) {
  const body = { account, codexHome, event: input };
  if (launchedBy) body.launchedBy = launchedBy;
  body.event = fitted(input, (event) => JSON.stringify({ ...body, event }).length);
  return body;
}

/** Corpo de POST /api/permissions: só o que o Habblaud usa (nada do transcript_path). */
export function permissionBody(input, account, codexHome, timeoutMs) {
  const body = { provider: 'codex', account, codexHome, session_id: input.session_id, tool_name: input.tool_name, tool_input: {}, timeout_ms: timeoutMs };
  for (const k of ['agent_id', 'agent_type', 'cwd', 'turn_id']) if (typeof input[k] === 'string') body[k] = input[k];
  body.tool_input = fitted(isObject(input.tool_input) ? input.tool_input : {}, (toolInput) => JSON.stringify({ ...body, tool_input: toolInput }).length);
  return body;
}

/** Saída do hook para uma decisão do Habblaud (undefined = sair sem decidir). Só allow e deny (+ message). */
export function decisionOutput(result) {
  if (!result || result.status !== 'decided') return undefined;
  if (result.behavior === 'allow') return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } };
  if (result.behavior === 'deny') {
    const reason = typeof result.message === 'string' && result.message.trim() ? result.message.trim().slice(0, 1_000) : '';
    const message = reason ? `Recusado pelo usuário no Habblaud: ${reason}` : 'Recusado pelo usuário no Habblaud.';
    return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message } } };
  }
  return undefined;
}

// ------------------------------------------------------------------ uso do plano

/** Versão "26.51204.51411" de uma pasta de extensão, para comparar número a número. */
function versionOf(name) {
  const m = /-(\d+(?:\.\d+)*)(?:-|$)/.exec(name);
  return m ? m[1].split('.').map(Number) : [];
}

function newerVersion(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

/** Binário do Codex: HABBLAUD_CODEX_BIN; no Windows, o codex.exe da extensão do VS Code de versão mais nova; senão `codex`. */
export function codexBin(env = process.env, platform = process.platform) {
  const fromEnv = typeof env.HABBLAUD_CODEX_BIN === 'string' ? env.HABBLAUD_CODEX_BIN.trim() : '';
  if (fromEnv) return fromEnv;
  if (platform === 'win32') {
    const ext = join(env.USERPROFILE || env.HOME || homedir(), '.vscode', 'extensions');
    let best;
    try {
      for (const name of readdirSync(ext)) {
        if (!name.startsWith('openai.chatgpt-')) continue;
        const bin = join(ext, name, 'bin', 'windows-x86_64', 'codex.exe');
        const version = versionOf(name);
        if ((!best || newerVersion(version, best.version)) && existsSync(bin)) best = { bin, version };
      }
    } catch {
      // sem a pasta de extensões
    }
    if (best) return best.bin;
  }
  return 'codex';
}

/** Uma janela do app-server ({usedPercent, windowDurationMins, resetsAt}) no formato dos rollouts; sem percentual = null. */
function rolloutWindow(w) {
  if (!isObject(w) || !Number.isFinite(w.usedPercent)) return null;
  const out = { used_percent: w.usedPercent };
  if (Number.isFinite(w.windowDurationMins)) out.window_minutes = w.windowDurationMins;
  if (Number.isFinite(w.resetsAt)) out.resets_at = w.resetsAt;
  return out;
}

/**
 * Resposta do `account/rateLimits/read` → o `rate_limits` dos rollouts (snake_case), que o servidor já sabe ler. Vale a
 * cota "codex" do mapa por cota; sem ele, o snapshot principal. Sem snapshot: undefined.
 */
export function rateLimitsOf(result) {
  if (!isObject(result)) return undefined;
  const byId = isObject(result.rateLimitsByLimitId) ? result.rateLimitsByLimitId.codex : undefined;
  const snap = isObject(byId) ? byId : result.rateLimits;
  if (!isObject(snap)) return undefined;
  const out = { limit_id: typeof snap.limitId === 'string' && snap.limitId ? snap.limitId : 'codex', primary: rolloutWindow(snap.primary), secondary: rolloutWindow(snap.secondary) };
  if (typeof snap.planType === 'string' && snap.planType) out.plan_type = snap.planType;
  if (typeof snap.rateLimitReachedType === 'string' && snap.rateLimitReachedType) out.rate_limit_reached_type = snap.rateLimitReachedType;
  return out;
}

/**
 * Pergunta ao app-server do Codex (stdio, JSON-RPC por linha) o uso da conta deste CODEX_HOME: initialize, initialized e
 * account/rateLimits/read. Não roda modelo. Devolve o `result` do read, ou undefined (erro, prazo, sem binário). Nunca lança.
 */
export function readRateLimits(bin, codexHome, env = process.env, timeoutMs = USAGE_TIMEOUT_MS) {
  return new Promise((ok) => {
    let child;
    let done = false;
    let timer;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        child?.kill();
      } catch {
        // já saiu
      }
      ok(v);
    };
    try {
      child = spawn(bin, ['app-server'], { env: { ...env, CODEX_HOME: codexHome }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    } catch (err) {
      debug(`codex app-server: ${err?.message ?? err}`);
      return ok(undefined);
    }
    timer = setTimeout(() => finish(undefined), timeoutMs);
    child.on('error', (err) => {
      debug(`codex app-server: ${err?.message ?? err}`);
      finish(undefined);
    });
    child.on('exit', () => finish(undefined));
    child.stdin.on('error', () => {});
    const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (!isObject(msg)) continue;
        if (msg.id === 1) {
          if (msg.error) return finish(undefined);
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/rateLimits/read', params: null });
        } else if (msg.id === 2) {
          return finish(msg.error ? undefined : msg.result);
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'habblaud', title: 'Habblaud', version: '1' } } });
  });
}

/** Lê o uso no Codex e manda para POST /api/codex/usage. Devolve o corpo aceito (200), ou undefined. Nunca lança. */
export async function refreshUsage(codexHome, env = process.env, read = readRateLimits) {
  try {
    const rateLimits = rateLimitsOf(await read(codexBin(env), codexHome, env));
    if (!rateLimits) return undefined;
    const body = { account: accountOf(codexHome), codexHome, rateLimits };
    const sent = await call(`http://127.0.0.1:${readConfig(env).port}`, 'POST', '/api/codex/usage', body, EVENT_TIMEOUT_MS, readKey(env));
    debug(`uso: ${sent ? `${sent.status} ${JSON.stringify(sent.json ?? null)}` : 'Habblaud fora do ar'}`);
    return sent?.status === 200 ? body : undefined;
  } catch (err) {
    debug(`uso: ${err?.message ?? err}`);
    return undefined;
  }
}

/** Lança a leitura do uso em segundo plano (outro processo deste arquivo, com --usage): o hook não espera. */
function startUsageRefresh(codexHome, env = process.env) {
  try {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--usage', codexHome], { env, detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch (err) {
    debug(`uso em segundo plano: ${err?.message ?? err}`);
  }
}

/** Marca da última leitura do uso desta conta: ~/.habblaud/codex-usage/<sha256 do CODEX_HOME, 16 hex>.stamp. */
export function usageStampPath(codexHome, env = process.env) {
  const id = createHash('sha256').update(codexHome).digest('hex').slice(0, 16);
  return join(env.HOME || homedir(), '.habblaud', USAGE_STAMP_DIR, `${id}.stamp`);
}

/** Está na hora de reler o uso desta conta? Sem marca, ilegível ou no futuro (o relógio voltou): sim. */
export function usageDue(codexHome, env = process.env, now = Date.now()) {
  try {
    const last = Number(readFileSync(usageStampPath(codexHome, env), 'utf8'));
    return !Number.isFinite(last) || last > now || now - last >= USAGE_EVERY_MS;
  } catch {
    return true;
  }
}

/** Marca a leitura antes de lançá-la: dois hooks seguidos da mesma conta não abrem dois app-servers. */
export function markUsage(codexHome, env = process.env, now = Date.now()) {
  try {
    const p = usageStampPath(codexHome, env);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, String(now));
  } catch (err) {
    // sem marca, o próximo evento lê de novo
    debug(`marca do uso: ${err?.message ?? err}`);
  }
}

/** Evento da sessão principal? Os de um subagente trazem o thread dele em agent_id. */
export function isMainSession(input) {
  const agent = typeof input?.agent_id === 'string' ? input.agent_id.trim().toLowerCase() : '';
  return !agent || agent === String(input.session_id).trim().toLowerCase();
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

/**
 * Requisição ao Habblaud local; null = fora do ar, tempo esgotado ou resposta ilegível. Com a chave, leva um nonce novo
 * e a prova do hook; `proven` = a resposta trouxe a prova do servidor para esse nonce (sem chave, nunca).
 */
async function call(base, method, path, body, timeoutMs, key) {
  try {
    const headers = body === undefined ? {} : { 'Content-Type': 'application/json' };
    const nonce = key ? `${Date.now()}.${randomBytes(16).toString('hex')}` : undefined;
    if (nonce) {
      headers[NONCE_HEADER] = nonce;
      headers[PROOF_HEADER] = keyProof(key, 'hook', nonce);
    }
    const res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: res.status, json, proven: !!nonce && provesServer(key, nonce, res.headers.get(PROOF_HEADER)) };
  } catch (err) {
    debug(`${method} ${path}: ${err?.name ?? 'erro'} ${err?.message ?? ''}`);
    return null;
  }
}

/**
 * Manda o evento e, no PermissionRequest, decide o pedido (ou não). Devolve a saída a imprimir, ou undefined. Nunca lança.
 * `onUsage(codexHome)`: chamado num SessionStart, Stop ou SessionEnd da sessão principal que o Habblaud aceitou (200),
 * para reler o uso, no máximo a cada USAGE_EVERY_MS por conta (a marca é gravada antes da chamada).
 */
export async function run(env = process.env, stdinText, onUsage) {
  const startedAt = Date.now();
  try {
    const raw = stdinText ?? (await readStdin());
    if (!raw) return undefined;
    let input;
    try {
      input = JSON.parse(raw);
    } catch {
      return undefined;
    }
    if (!isObject(input) || typeof input.hook_event_name !== 'string' || typeof input.session_id !== 'string' || !input.session_id) return undefined;
    const event = input.hook_event_name;
    if (!OBSERVED.has(event)) return undefined;

    const cfg = readConfig(env);
    const key = readKey(env);
    const codexHome = codexHomeOf(env, input);
    const account = accountOf(codexHome);
    const base = `http://127.0.0.1:${cfg.port}`;
    const sent = await call(base, 'POST', '/api/codex/events', eventBody(input, account, codexHome, launcherOf(env)), event === 'SessionEnd' ? SESSION_END_TIMEOUT_MS : EVENT_TIMEOUT_MS, key);
    debug(`${event}: ${sent ? `${sent.status} ${JSON.stringify(sent.json ?? null)}${sent.proven ? ' (provado)' : ''}` : 'Habblaud fora do ar'}`);
    if (onUsage && sent?.status === 200 && USAGE_EVENTS.has(event) && isMainSession(input) && usageDue(codexHome, env)) {
      markUsage(codexHome, env);
      onUsage(codexHome);
    }
    if (event !== 'PermissionRequest' || typeof input.tool_name !== 'string' || !input.tool_name) return undefined;
    // Sem resposta nem ao evento: o Habblaud está fora do ar (ou travado); a aprovação segue no terminal.
    if (!sent) return undefined;
    // Sem a chave, ou o evento respondido sem a prova do servidor: não dá para saber se é o Habblaud desta máquina
    // (pode ser quem ocupou a porta). Nunca decide; nem registra (o cartão ficaria sem ninguém para ouvir a resposta).
    if (!key || !sent.proven) {
      debug(key ? 'resposta sem a prova do Habblaud: vale o terminal' : `sem a chave em ~/.habblaud/${KEY_FILE}: vale o terminal`);
      return undefined;
    }

    // A espera conta desde o início do hook (o Codex só mostra a aprovação no terminal quando ele termina).
    const deadline = startedAt + cfg.waitMs;
    const reg = await call(base, 'POST', '/api/permissions', permissionBody(input, account, codexHome, Math.max(0, deadline - Date.now())), REGISTER_TIMEOUT_MS, key);
    if (!reg || reg.status !== 201 || !reg.proven || typeof reg.json?.id !== 'string') {
      debug(`sem desvio (${reg ? `${reg.status} ${JSON.stringify(reg.json ?? null)}${reg.proven ? '' : ', sem prova'}` : 'Habblaud fora do ar'})`);
      return undefined;
    }
    const id = encodeURIComponent(reg.json.id);
    for (;;) {
      const left = deadline - Date.now();
      if (left <= 0) {
        debug('tempo esgotado: vale o terminal');
        return undefined;
      }
      const waitS = Math.max(0.05, Math.min(POLL_S, left / 1_000));
      const r = await call(base, 'GET', `/api/permissions/${id}/wait?timeout=${waitS}`, undefined, waitS * 1_000 + 5_000, key);
      // Sem a prova do servidor, nem "pending" vale: quem respondeu não é o Habblaud desta máquina.
      if (!r || r.status !== 200 || !r.proven) return undefined;
      if (r.json?.status === 'pending') continue;
      debug(`resposta: ${JSON.stringify(r.json)}`);
      return decisionOutput(r.json);
    }
  } catch (err) {
    debug(`erro: ${err?.message ?? err}`);
    return undefined;
  }
}

export async function main() {
  if (process.argv[2] === '--usage') {
    // O processo de segundo plano lançado pelo hook: lê o uso no Codex, manda e sai.
    setTimeout(() => process.exit(0), USAGE_TIMEOUT_MS + 5_000).unref();
    if (process.argv[3]) await refreshUsage(process.argv[3]);
    setTimeout(() => process.exit(0), 1_000).unref();
    return;
  }
  const { waitMs } = readConfig();
  // Rede de segurança: nada mantém o processo vivo além da espera (o Codex também tem o tempo limite do hook).
  setTimeout(() => process.exit(0), waitMs + 15_000).unref();
  const out = await run(process.env, undefined, (codexHome) => startUsageRefresh(codexHome));
  // Sem process.exit() logo depois do fetch: no Windows (Node 23 até 24.19) ele derruba o processo com 0xC0000409
  // enquanto o V8 ainda compila em segundo plano o parser do fetch (nodejs/node#56645). O processo sai sozinho quando
  // o loop esvazia, o que também espera a escrita da decisão no pipe; se algo ainda segurar o loop, o process.exit
  // vem 1 s depois.
  const finish = () => setTimeout(() => process.exit(0), 1_000).unref();
  if (out) process.stdout.write(`${JSON.stringify(out)}\n`, finish);
  else finish();
}

function isMain() {
  try {
    return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) main().catch(() => process.exit(0));
