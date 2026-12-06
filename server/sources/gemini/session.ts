// Interpretação das sessões do Google Antigravity e do Gemini CLI:
//
// 1. Google Antigravity (2.0 / CLI / IDE / ACP):
//    `brain/<conversationId>/.system_generated/logs/transcript.jsonl`
//    Cada linha é um passo JSON: `USER_INPUT`, `PLANNER_RESPONSE` (model, input_tokens, cache_read_tokens,
//    output_tokens, thinking, content, tool_calls: [{name, args}]), `GENERIC`, `SYSTEM_MESSAGE`, `ERROR_MESSAGE`.
//
// 2. Gemini CLI moderno (`tmp/<projectHash>/chats/session-*.jsonl`):
//    Linha 1 = metadados (`sessionId`, `projectHash`, `startTime`, `lastUpdated`, `kind`, `cwd?`).
//    Demais linhas = mensagens (`type: "user" | "gemini" | "info" | "error"`) ou patches (`$set: {lastUpdated}`).
//
// 3. Gemini CLI legado (`tmp/<projectHash>/chats/session-*.json`):
//    Objeto JSON único com `sessionId`, `projectHash`, `startTime`, `lastUpdated`, `messages: [...]`.
//
// Todo texto visível passa por `maskSecrets` e `truncate`. Linhas desconhecidas ou inválidas são ignoradas.
import { describePrompt, describeTool, maskSecrets, SPECIAL, truncate, type ActivityDescription } from '../../../shared/activity';
import type { Activity, AgentStats, TaskItem, TaskStatus } from '../../../shared/types';
import type { ParsedActivity } from '../transcript';
import { tr } from '../../../shared/i18n';

type Rec = Record<string, unknown>;

const TITLE_MAX = 100;
/** Id seguro de sessão (UUID do Antigravity ou id de sessão do Gemini CLI, sem separadores de caminho). */
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,127}$/;

function rec(v: unknown): Rec | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function toMs(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e12 ? Math.round(v * 1000) : Math.round(v);
  if (typeof v !== 'string') return undefined;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : t;
}

export function isGeminiSessionId(v: unknown): v is string {
  return typeof v === 'string' && SESSION_ID_RE.test(v) && !v.includes('..');
}

// ------------------------------------------------------------------ estado & sinais

export interface GeminiMeta {
  sessionId?: string;
  projectHash?: string;
  cwd?: string;
  startedAt?: number;
  lastUpdated?: number;
  /** 'antigravity' | 'gemini-cli' */
  format?: 'antigravity' | 'gemini-cli';
}

export type GeminiSignal =
  | { type: 'meta'; meta: GeminiMeta }
  | { type: 'turnStart' }
  | { type: 'turnEnd' }
  | { type: 'waiting'; reason: string }
  | { type: 'progress' };

export interface GeminiState {
  meta?: GeminiMeta;
  format?: 'antigravity' | 'gemini-cli';
  title?: string;
  model?: string;
  cwd?: string;
  firstAt?: number;
  lastAt?: number;
  turnOpen?: boolean;
  stats: AgentStats;
  tasks: TaskItem[];
  current?: Activity;
  seq: number;
  /** Caminhos vistos em argumentos de ferramenta (para deduzir o projeto quando não há cwd explícito). */
  seenPaths: string[];
}

export interface GeminiLineResult {
  at: number;
  activities: ParsedActivity[];
  signals: GeminiSignal[];
  changed: boolean;
}

export interface GeminiParseCtx {
  idPrefix: string;
  now: number;
  /** false = só atualiza estado/título/números sem montar atividades. */
  activities?: boolean;
}

export function createGeminiState(meta?: GeminiMeta): GeminiState {
  const s: GeminiState = {
    meta,
    format: meta?.format,
    cwd: meta?.cwd,
    firstAt: meta?.startedAt,
    lastAt: meta?.lastUpdated ?? meta?.startedAt,
    stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
    tasks: [],
    seq: 0,
    seenPaths: [],
  };
  return s;
}

// ------------------------------------------------------------------ ferramentas

/**
 * O Antigravity serializa cada valor de `tool_calls[].args` no `transcript.jsonl` como string JSON
 * (ex.: `Path: "\"C:\\\\Users\\\\ExampleUser\\\\demo\\\\package.json\""`, `steps: "[{...}]"`).
 * Decodifica esses valores de volta para o tipo real sem quebrar argumentos já decodificados.
 */
export function decodeAntigravityArgs(raw: Rec): Rec {
  const out: Rec = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== 'string') {
      out[k] = v;
      continue;
    }
    const s = v.trim();
    if (!s) {
      out[k] = v;
      continue;
    }
    const ch = s[0];
    if (ch === '"' || ch === '[' || ch === '{' || s === 'true' || s === 'false' || s === 'null' || /^-?\d+(?:\.\d+)?$/.test(s)) {
      try {
        out[k] = JSON.parse(s);
        continue;
      } catch {
        // fica como string original
      }
    }
    out[k] = v;
  }
  return out;
}

/** Extrai o caminho de arquivo/pasta mais provável dos argumentos de uma ferramenta do Antigravity ou Gemini CLI. */
export function extractToolPath(args: Rec): string | undefined {
  for (const k of ['Path', 'TargetFile', 'AbsolutePath', 'File', 'SearchPath', 'DirectoryPath', 'SearchDirectory', 'Cwd', 'file_path', 'path', 'dir_path', 'directory', 'target_file']) {
    const v = str(args[k]);
    if (v) return v;
  }
  return undefined;
}

/**
 * Converte uma chamada de ferramenta do Antigravity ou do Gemini CLI em ActivityDescription (reaproveita describeTool
 * do shared/activity.ts mapeando os nomes nativos para o vocabulário do escritório).
 */
export function describeGeminiTool(rawName: string, rawArgs: Rec): { desc: ActivityDescription; tool: string } {
  const name = rawName.trim();
  const lower = name.toLowerCase();
  const pathArg = extractToolPath(rawArgs);

  // MCP explícito no Antigravity (call_mcp_tool) ou prefixo mcp_*
  if (lower === 'call_mcp_tool') {
    const server = str(rawArgs.ServerName) ?? str(rawArgs.server) ?? 'mcp';
    const tool = str(rawArgs.ToolName) ?? str(rawArgs.tool) ?? name;
    const mcp = `mcp__${server}__${tool}`;
    return { desc: describeTool(mcp, rec(rawArgs.Arguments) ?? {}), tool: mcp };
  }
  if (lower.startsWith('mcp_')) {
    const normalized = `mcp__${name.slice(4).replace(/^_/, '')}`;
    return { desc: describeTool(normalized, rawArgs), tool: normalized };
  }

  switch (lower) {
    case 'read_file':
    case 'view_file':
    case 'view_file_outline':
    case 'view_code_item':
    case 'read_many_files':
      return { desc: describeTool('Read', { file_path: pathArg ?? '' }), tool: name };
    case 'write_file':
    case 'write_to_file':
      return { desc: describeTool('Write', { file_path: pathArg ?? '' }), tool: name };
    case 'edit_file':
    case 'replace_file_content':
    case 'multi_replace_file_content':
    case 'replace':
      return { desc: describeTool('Edit', { file_path: pathArg ?? '' }), tool: name };
    case 'run_command':
    case 'run_shell_command': {
      const command = str(rawArgs.CommandLine) ?? str(rawArgs.command) ?? '';
      const description = str(rawArgs.toolSummary) ?? str(rawArgs.description);
      return { desc: describeTool('Bash', { command, ...(description ? { description } : {}) }), tool: name };
    }
    case 'grep_search':
    case 'search_file_content':
    case 'ripgrep': {
      const pattern = str(rawArgs.Query) ?? str(rawArgs.pattern) ?? str(rawArgs.query) ?? '';
      return { desc: describeTool('Grep', { pattern, ...(pathArg ? { path: pathArg } : {}) }), tool: name };
    }
    case 'find_by_name':
    case 'glob':
    case 'list_dir':
    case 'list_directory': {
      const pattern = str(rawArgs.Pattern) ?? str(rawArgs.pattern) ?? pathArg ?? '';
      return { desc: describeTool('Glob', { pattern, ...(pathArg ? { path: pathArg } : {}) }), tool: name };
    }
    case 'search_web':
    case 'google_web_search': {
      const query = str(rawArgs.query) ?? str(rawArgs.Query) ?? '';
      return { desc: describeTool('WebSearch', { query }), tool: name };
    }
    case 'web_fetch':
    case 'read_url_content': {
      const url = str(rawArgs.url) ?? str(rawArgs.Url) ?? str(rawArgs.prompt) ?? '';
      return { desc: describeTool('WebFetch', { url }), tool: name };
    }
    case 'ask_question':
      return { desc: describeTool('AskUserQuestion', rawArgs), tool: name };
    case 'invoke_subagent':
    case 'delegate_task': {
      const description = str(rawArgs.Role) ?? str(rawArgs.toolSummary) ?? str(rawArgs.title) ?? str(rawArgs.Prompt) ?? '';
      return { desc: describeTool('Agent', { description }), tool: name };
    }
    case 'update_steps':
    case 'write_todos':
      return {
        desc: { kind: 'plan', icon: '📋', text: tr('Atualizando o plano') },
        tool: name,
      };
    case 'send_message':
      return {
        desc: { kind: 'communicate', icon: '💬', text: tr('Conversando com subagente') },
        tool: name,
      };
    default:
      if (lower.startsWith('browser_') || lower.startsWith('preview_')) {
        const detail = str(rawArgs.toolSummary) ?? str(rawArgs.url) ?? str(rawArgs.action);
        return {
          desc: {
            kind: 'browser',
            icon: '🌐',
            text: detail ? truncate(maskSecrets(detail), 46) : tr('Usando o navegador'),
            ...(detail ? { detail: truncate(maskSecrets(detail), 300) } : {}),
          },
          tool: name,
        };
      }
      return { desc: describeTool(name, rawArgs), tool: name };
  }
}

/** Converte `steps` do Antigravity `update_steps` ou `todos` do Gemini CLI em TaskItem[]. */
function parseTaskList(raw: unknown): TaskItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: TaskItem[] = [];
  raw.forEach((item, idx) => {
    const o = rec(item);
    if (!o) return;
    const title = str(o.title) ?? str(o.description) ?? str(o.content);
    if (!title) return;
    const stRaw = (str(o.status) ?? 'pending').toLowerCase();
    const status: TaskStatus = stRaw === 'done' || stRaw === 'completed' ? 'completed' : stRaw === 'in_progress' || stRaw === 'running' ? 'in_progress' : 'pending';
    out.push({ id: str(o.id) ?? String(idx + 1), title: truncate(maskSecrets(title), 120), status });
  });
  return out.length ? out : undefined;
}

/** Converte uma URI `file:///...` (como `workspace_uris` do Antigravity) em caminho de sistema normalizado. */
export function fileUriToPath(raw: string): string | undefined {
  const s = raw.trim();
  if (!/^file:\/\//i.test(s)) return undefined;
  let pathPart = s.replace(/^file:\/\//i, '');
  try {
    pathPart = decodeURIComponent(pathPart);
  } catch {
    // mantém sem decodificar
  }
  // Windows: /c:/www/App ou /C:/www/App -> C:\www\App
  const win = /^\/([A-Za-z]):(\/.*)?$/.exec(pathPart);
  if (win) {
    const rest = (win[2] ?? '/').replace(/\//g, '\\').replace(/\\+$/, '');
    return `${win[1].toUpperCase()}:${rest || '\\'}`;
  }
  return pathPart.replace(/\/+$/, '') || '/';
}

/** Normaliza letra de unidade Windows para maiúscula (`c:\www\App` -> `C:\www\App`) e remove barra final. */
function normalizeWinDrive(p: string): string {
  const trimmed = p.trim();
  const m = /^([A-Za-z]):([\\/].*)?$/.exec(trimmed);
  if (m) {
    const rest = (m[2] ?? '\\').replace(/[\\/]+$/, '');
    return `${m[1].toUpperCase()}:${rest || '\\'}`;
  }
  return trimmed.length > 1 ? trimmed.replace(/[\\/]+$/, '') : trimmed;
}

/** Caminho absoluto em POSIX ou Windows (funciona mesmo dentro do container Linux lendo sessões do Windows). */
function isAbsPath(p: string): boolean {
  return p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p);
}

/** Pasta pai independente de SO (aceita `/` e `\`). */
function parentDir(p: string): string {
  const clean = p.replace(/[\\/]+$/, '');
  const i = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  if (i < 0) return clean;
  if (i === 0) return '/';
  if (i === 2 && /^[A-Za-z]:/.test(clean)) return `${clean.slice(0, 2)}\\`;
  return clean.slice(0, i);
}

function sameOrInside(path: string, root: string): boolean {
  const p = path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const r = root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return p === r || p.startsWith(`${r}/`);
}

function matchKnownProjectRoot(p: string, projectRoots?: ReadonlyMap<string, string>): string | undefined {
  if (!projectRoots?.size) return undefined;
  let best: string | undefined;
  for (const root of projectRoots.values()) {
    const norm = normalizeWinDrive(root);
    if (sameOrInside(p, norm) && (!best || norm.length > best.length)) best = norm;
  }
  return best;
}

/**
 * Normaliza um caminho de projeto/arquivo (incluindo URIs `file://` e worktrees do T3):
 * - Ignora pastas internas de dados (`.gemini/`, `.t3/userdata`, `.t3/caches`, etc.);
 * - Mapeia worktrees do T3 (`<base>/.t3/worktrees/<projeto>/<worktree>/...`) para o projeto real via `projectRoots`
 *   (ou `<base>/<projeto>` como reserva);
 * - Encaixa arquivos dentro de um projeto conhecido em `projectRoots` direto na raiz do projeto.
 */
export function normalizeGeminiWorkspace(rawPath: string, projectRoots?: ReadonlyMap<string, string>): string | undefined {
  const raw = rawPath.trim();
  if (!raw) return undefined;
  const converted = fileUriToPath(raw) ?? raw;
  const p = normalizeWinDrive(converted);
  if (!isAbsPath(p)) return undefined;
  if (/[\\/]\.gemini(?:[\\/]|$)/i.test(p)) return undefined;
  if (/[\\/]\.t3[\\/](?:userdata|caches|runtime|bin|tools)(?:[\\/]|$)/i.test(p)) return undefined;

  // Worktree do T3 Code conta como o projeto pai (<base>/.t3/worktrees/<projeto>/<worktree>/...)
  const wt = /^(.+)[\\/]\.t3[\\/]worktrees[\\/]([^\\/]+)[\\/][^\\/]+(?:[\\/].*)?$/i.exec(p);
  if (wt) {
    const base = wt[1];
    const projName = wt[2];
    const mapped = projectRoots?.get(projName.toLowerCase());
    if (mapped) return normalizeWinDrive(mapped);
    const sep = base.includes('\\') ? '\\' : '/';
    return normalizeWinDrive(`${base}${sep}${projName}`);
  }

  const known = matchKnownProjectRoot(p, projectRoots);
  if (known) return known;

  const looksFile = /\.[A-Za-z0-9]{1,8}$/.test(p);
  return looksFile ? parentDir(p) : p;
}

/**
 * Tenta deduzir a pasta de projeto real a partir de caminhos absolutos vistos nas ferramentas (ex.:
 * `/home/ana/app/src/index.ts` → `/home/ana/app/src` ou `C:\Users\u\.t3\worktrees\habblaud\branch\...` → projeto
 * `habblaud`). Funciona com caminhos Windows mesmo quando o servidor roda em Linux (Docker).
 */
export function inferWorkspacePath(paths: readonly string[], projectRoots?: ReadonlyMap<string, string>): string | undefined {
  const dirs = paths.map((p) => normalizeGeminiWorkspace(p, projectRoots)).filter((p): p is string => !!p);
  if (!dirs.length) return undefined;
  // Se algum caminho bateu com uma raiz de projeto conhecida, prefere-a.
  if (projectRoots?.size) {
    const knownHit = dirs.find((d) => matchKnownProjectRoot(d, projectRoots) === d);
    if (knownHit) return knownHit;
  }
  if (dirs.length === 1) return dirs[0];
  const split = (p: string) => p.split(/[\\/]+/).filter(Boolean);
  const sep = dirs[0].includes('\\') ? '\\' : '/';
  const root = dirs[0].startsWith('/') ? '/' : '';
  let common = split(dirs[0]);
  for (let i = 1; i < dirs.length; i++) {
    const segs = split(dirs[i]);
    let k = 0;
    while (k < common.length && k < segs.length && common[k].toLowerCase() === segs[k].toLowerCase()) k++;
    common = common.slice(0, k);
    if (!common.length) return dirs[0];
  }
  // Evita colapsar tudo até a raiz do disco ("C:" ou "/") ou "/Users/nome".
  if (common.length <= 2) return dirs[0];
  return root + common.join(sep);
}

// ------------------------------------------------------------------ extração de texto

/** Texto de `content` do Gemini CLI (pode ser string ou array de `{text}` / `{inlineData}`). */
export function geminiContentText(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim();
  if (!Array.isArray(raw)) return '';
  const parts: string[] = [];
  for (const p of raw) {
    if (typeof p === 'string') parts.push(p);
    else {
      const o = rec(p);
      const t = str(o?.text);
      if (t) parts.push(t);
    }
  }
  return parts.join('\n').trim();
}

/** Remove quebras de linha, mascara segredos e trunca um título de sessão para exibição segura. */
export function sanitizeGeminiTitle(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  return truncate(maskSecrets(collapsed.slice(0, 1_000)), TITLE_MAX);
}

/**
 * Remove blocos e prefixos técnicos injetados pelo T3 Code (`<t3_code_instructions>`, `<runtime_info>`,
 * `[T3 Code: ...]`, `<user_request>`, `Act as the ... sub-agent for this task.`) para extrair a primeira frase real
 * do pedido. Se o texto truncado só contiver instruções injetadas (sem pedido real), devolve string vazia para que o
 * leitor tente `transcript_full.jsonl` ou o título dos metadados da sessão/thread.
 */
export function cleanPromptForTitle(raw: string): string {
  // Remove blocos de instruções do T3 (fechados ou truncados sem tag de fechamento)
  let s = raw
    .replace(/<t3_code_instructions>[\s\S]*?(?:<\/t3_code_instructions>|$)/gi, ' ')
    .replace(/<runtime_info>[\s\S]*?(?:<\/runtime_info>|$)/gi, ' ')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?(?:<\/ADDITIONAL_METADATA>|$)/gi, ' ')
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?(?:<\/USER_SETTINGS_CHANGE>|$)/gi, ' ');

  // Se houver <user_request>...</user_request>, prioriza o conteúdo interno
  const inner = /<user_request>([\s\S]*?)(?:<\/user_request>|$)/i.exec(s);
  if (inner) s = inner[1];
  s = s.replace(/<\/?(?:USER_REQUEST|user_request)>/gi, ' ').trim();

  // Extrai possível título de thread/tarefa mencionado no cabeçalho [T3 Code: ... "Título" ...] como reserva
  let threadHint = '';
  const bannerRe = /^\s*\[T3 Code:(?:[^\]"]|"[^"]*")*(?:\]|$)/i;
  const subagentPrefixRe = /^\s*Act as (?:the|a|an)\s+(?:[^\r\n]{1,80}?\s+)?sub-?agent\s+for\s+this\s+task\.?(?:\s+|$)/i;
  while (s) {
    const banner = bannerRe.exec(s);
    if (banner) {
      if (!threadHint) {
        const quoted = /(?:in T3 thread|delegated task)\s+"([^"]{2,120})"/i.exec(banner[0]);
        if (quoted) threadHint = quoted[1].trim();
      }
      s = s.slice(banner[0].length).trim();
      continue;
    }
    const sub = subagentPrefixRe.exec(s);
    if (sub) {
      s = s.slice(sub[0].length).trim();
      continue;
    }
    break;
  }

  // Pega a primeira linha significativa (pula linhas vazias e separadores)
  const lines = s
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^[-=_*#]{2,}$/.test(l));
  const picked = lines[0] ?? threadHint;
  return picked.replace(/\s+/g, ' ').trim();
}

// ------------------------------------------------------------------ parser por linha

function pushActivity(
  state: GeminiState,
  out: GeminiLineResult,
  ctx: GeminiParseCtx,
  desc: ActivityDescription,
  opts: { key?: string; tool?: string; error?: boolean; current?: boolean } = {},
): void {
  if (ctx.activities === false) return;
  const id = `${ctx.idPrefix}#${opts.key ?? `g${++state.seq}`}`;
  const act: Activity = { id, at: out.at, ...desc };
  if (opts.tool) act.tool = opts.tool;
  if (opts.error) act.error = true;
  const current = opts.current ?? true;
  if (current) state.current = act;
  out.activities.push({ activity: act, current });
}

function recordPrompt(state: GeminiState, out: GeminiLineResult, ctx: GeminiParseCtx, raw: string, key?: string): void {
  const cleaned = cleanPromptForTitle(raw);
  if (!cleaned) return;
  if (state.title === undefined) {
    const safe = sanitizeGeminiTitle(cleaned);
    if (safe) {
      state.title = safe;
      out.changed = true;
    }
  }
  pushActivity(state, out, ctx, describePrompt(cleaned), { key });
}

function recordPath(state: GeminiState, p: string | undefined): void {
  if (!p || !isAbsPath(p)) return;
  if (state.seenPaths.length < 32 && !state.seenPaths.includes(p)) state.seenPaths.push(p);
}

/** Interpreta uma linha JSON de Antigravity (`transcript.jsonl`) ou Gemini CLI (`session-*.jsonl`). */
export function parseGeminiLine(state: GeminiState, rawLine: string, ctx: GeminiParseCtx): GeminiLineResult {
  const out: GeminiLineResult = { at: ctx.now, activities: [], signals: [], changed: false };
  if (rawLine.length < 2) return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawLine);
  } catch {
    return out;
  }
  const j = rec(parsed);
  if (!j) return out;

  // ---- 1. Gemini CLI: cabeçalho de metadados (linha 1 do session-*.jsonl)
  if (typeof j.sessionId === 'string' && !j.type && !j.step_index) {
    state.format = 'gemini-cli';
    const startedAt = toMs(j.startTime);
    const lastUpdated = toMs(j.lastUpdated);
    const cwd = str(j.cwd);
    const meta: GeminiMeta = {
      sessionId: j.sessionId,
      projectHash: str(j.projectHash),
      cwd,
      startedAt,
      lastUpdated,
      format: 'gemini-cli',
    };
    state.meta = meta;
    if (cwd) state.cwd = cwd;
    if (startedAt !== undefined && (state.firstAt === undefined || startedAt < state.firstAt)) state.firstAt = startedAt;
    const at = lastUpdated ?? startedAt;
    if (at !== undefined) {
      out.at = at;
      if (state.lastAt === undefined || at > state.lastAt) state.lastAt = at;
    }
    out.signals.push({ type: 'meta', meta });
    out.changed = true;
    // Se for o formato legado monolithic JSON passado inteiro numa linha só, também processa `messages`.
    if (Array.isArray(j.messages)) {
      for (const m of j.messages) {
        const mo = rec(m);
        if (mo) applyGeminiCliMessage(state, mo, out, ctx);
      }
    }
    return out;
  }

  // ---- 2. Gemini CLI: patch de estado ($set / $rewindTo)
  const setObj = rec(j.$set);
  if (setObj) {
    const lu = toMs(setObj.lastUpdated);
    if (lu !== undefined) {
      out.at = lu;
      if (state.lastAt === undefined || lu > state.lastAt) state.lastAt = lu;
    }
    return out;
  }

  // ---- 3. Google Antigravity: passos com `step_index` ou tipos em MAIÚSCULAS
  const typeStr = str(j.type);
  if (typeof j.step_index === 'number' || (typeStr && /^(USER_INPUT|PLANNER_RESPONSE|GENERIC|SYSTEM_MESSAGE|EPHEMERAL_MESSAGE|ERROR_MESSAGE|CHECKPOINT)$/.test(typeStr))) {
    applyAntigravityStep(state, j, out, ctx);
    return out;
  }

  // ---- 4. Gemini CLI: mensagens individuais (`type: "user" | "gemini" | "info" | "error"`)
  if (typeStr === 'user' || typeStr === 'gemini' || typeStr === 'info' || typeStr === 'error') {
    applyGeminiCliMessage(state, j, out, ctx);
    return out;
  }

  return out;
}

/** Interpreta um arquivo completo legado do Gemini CLI (`session-*.json`). */
export function parseGeminiJsonSession(state: GeminiState, rawText: string, ctx: GeminiParseCtx): GeminiLineResult {
  return parseGeminiLine(state, rawText, ctx);
}

/** Passo do Antigravity `transcript.jsonl`. */
function applyAntigravityStep(state: GeminiState, j: Rec, out: GeminiLineResult, ctx: GeminiParseCtx): void {
  state.format = 'antigravity';
  const ts = toMs(j.created_at);
  if (ts !== undefined) {
    out.at = ts;
    if (state.firstAt === undefined || ts < state.firstAt) state.firstAt = ts;
    if (state.lastAt === undefined || ts > state.lastAt) state.lastAt = ts;
  }
  const stepKey = typeof j.step_index === 'number' ? `s${j.step_index}` : undefined;
  const type = str(j.type) ?? '';
  const status = str(j.status) ?? '';

  if (type === 'USER_INPUT') {
    state.turnOpen = true;
    out.signals.push({ type: 'turnStart' });
    const content = str(j.content) ?? '';
    recordPrompt(state, out, ctx, content, stepKey);
    return;
  }

  if (type === 'PLANNER_RESPONSE') {
    const model = str(j.model);
    if (model && model !== state.model) {
      state.model = model;
      out.changed = true;
    }
    const inputTok = num(j.input_tokens) ?? 0;
    const cacheTok = num(j.cache_read_tokens) ?? 0;
    const outputTok = num(j.output_tokens) ?? 0;
    if (inputTok || cacheTok || outputTok) {
      state.stats.tokensIn += inputTok + cacheTok;
      state.stats.tokensOut += outputTok;
      out.changed = true;
    }

    const calls = Array.isArray(j.tool_calls) ? j.tool_calls : [];
    const content = str(j.content);
    const thinking = str(j.thinking);

    if (calls.length) {
      state.turnOpen = true;
      out.signals.push({ type: 'turnStart' });
      let askedUser = false;
      calls.forEach((rawCall, idx) => {
        const tc = rec(rawCall);
        const toolName = str(tc?.name);
        if (!toolName) return;
        const args = decodeAntigravityArgs(rec(tc?.args) ?? {});
        state.stats.toolCalls++;
        out.changed = true;
        const lower = toolName.toLowerCase();
        if (lower === 'invoke_subagent' || lower === 'delegate_task') state.stats.subagents++;
        if (lower === 'ask_question') askedUser = true;
        if (lower === 'update_steps') {
          const tasks = parseTaskList(args.steps);
          if (tasks) state.tasks = tasks;
        }
        recordPath(state, extractToolPath(args));
        const { desc, tool } = describeGeminiTool(toolName, args);
        pushActivity(state, out, ctx, desc, { key: stepKey ? `${stepKey}.${idx}` : undefined, tool });
      });
      if (askedUser) out.signals.push({ type: 'waiting', reason: tr('responder uma pergunta') });
      return;
    }

    if (content) {
      pushActivity(state, out, ctx, SPECIAL.respond(content), { key: stepKey });
      if (status === 'DONE' || !status) {
        state.turnOpen = false;
        out.signals.push({ type: 'turnEnd' });
      } else {
        out.signals.push({ type: 'progress' });
      }
      return;
    }

    if (thinking) {
      if (state.current?.kind !== 'think' || out.at - state.current.at >= 30_000) {
        pushActivity(state, out, ctx, SPECIAL.think(), { key: stepKey });
      }
      out.signals.push({ type: 'progress' });
    }
    return;
  }

  if (type === 'ERROR_MESSAGE' || status === 'ERROR') {
    const err = str(j.error) ?? str(j.content) ?? tr('erro no agente');
    pushActivity(state, out, ctx, SPECIAL.error(err), { key: stepKey, error: true });
    out.signals.push({ type: 'progress' });
    return;
  }

  if (type === 'GENERIC') {
    if (status === 'RUNNING') {
      state.turnOpen = true;
      out.signals.push({ type: 'turnStart' });
    } else {
      out.signals.push({ type: 'progress' });
    }
  }
}

/** Mensagem individual do Gemini CLI (`session-*.jsonl` ou `messages[]` do `session-*.json`). */
function applyGeminiCliMessage(state: GeminiState, j: Rec, out: GeminiLineResult, ctx: GeminiParseCtx): void {
  state.format = 'gemini-cli';
  const ts = toMs(j.timestamp);
  if (ts !== undefined) {
    out.at = ts;
    if (state.firstAt === undefined || ts < state.firstAt) state.firstAt = ts;
    if (state.lastAt === undefined || ts > state.lastAt) state.lastAt = ts;
  }
  const msgKey = str(j.id);
  const type = str(j.type);

  if (type === 'user') {
    state.turnOpen = true;
    out.signals.push({ type: 'turnStart' });
    const text = geminiContentText(j.displayContent ?? j.content);
    recordPrompt(state, out, ctx, text, msgKey);
    return;
  }

  if (type === 'gemini') {
    const model = str(j.model);
    if (model && model !== state.model) {
      state.model = model;
      out.changed = true;
    }
    const tokens = rec(j.tokens);
    if (tokens) {
      const tin = num(tokens.input) ?? 0;
      const tout = (num(tokens.output) ?? 0) + (num(tokens.thoughts) ?? 0);
      if (tin || tout) {
        state.stats.tokensIn += tin;
        state.stats.tokensOut += tout;
        out.changed = true;
      }
    }

    const calls = Array.isArray(j.toolCalls) ? j.toolCalls : [];
    let anyRunning = false;
    let anyAwaiting = false;
    calls.forEach((rawCall, idx) => {
      const tc = rec(rawCall);
      const toolName = str(tc?.name);
      if (!toolName) return;
      const args = rec(tc?.args) ?? rec(tc?.input) ?? {};
      const tcStatus = (str(tc?.status) ?? '').toLowerCase();
      if (tcStatus === 'executing' || tcStatus === 'scheduled' || tcStatus === 'validating') anyRunning = true;
      if (tcStatus === 'awaiting_approval') anyAwaiting = true;
      state.stats.toolCalls++;
      out.changed = true;
      if (toolName.toLowerCase() === 'write_todos') {
        const tasks = parseTaskList(args.todos ?? args.tasks);
        if (tasks) state.tasks = tasks;
      }
      recordPath(state, extractToolPath(args));
      const { desc, tool } = describeGeminiTool(toolName, args);
      const callId = str(tc?.id) ?? (msgKey ? `${msgKey}.t${idx}` : undefined);
      pushActivity(state, out, ctx, desc, { key: callId, tool, error: tcStatus === 'error' });
    });

    const text = geminiContentText(j.content);
    const thoughts = Array.isArray(j.thoughts) ? j.thoughts : [];

    if (anyAwaiting) {
      state.turnOpen = true;
      out.signals.push({ type: 'waiting', reason: tr('aprovar uma ferramenta') });
      return;
    }
    if (anyRunning) {
      state.turnOpen = true;
      out.signals.push({ type: 'turnStart' });
      return;
    }
    if (text) {
      pushActivity(state, out, ctx, SPECIAL.respond(text), { key: msgKey ? `${msgKey}.r` : undefined });
      state.turnOpen = false;
      out.signals.push({ type: 'turnEnd' });
      return;
    }
    if (thoughts.length && !calls.length) {
      if (state.current?.kind !== 'think' || out.at - state.current.at >= 30_000) {
        pushActivity(state, out, ctx, SPECIAL.think(), { key: msgKey ? `${msgKey}.th` : undefined });
      }
      out.signals.push({ type: 'progress' });
      return;
    }
    if (calls.length) {
      out.signals.push({ type: 'progress' });
    }
    return;
  }

  if (type === 'error') {
    const text = geminiContentText(j.content) || tr('erro no Gemini CLI');
    pushActivity(state, out, ctx, SPECIAL.error(text), { key: msgKey, error: true });
    out.signals.push({ type: 'progress' });
  }
}
