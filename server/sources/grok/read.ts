// Leitura dos arquivos que o Grok Build (CLI `grok`) grava em `<GROK_HOME>` para uma sessão aberta.
// Só estes, e só os campos usados pelo escritório:
//   active_sessions.json   quem está aberto (session_id, pid, cwd, opened_at)
//   summary.json           título, modelo, cwd, tipo (subagente ou não), branch
//   updates.jsonl          o que a sessão está fazendo (ferramentas, fim de turno, plano)
//   usage.json             tokens e custo da sessão (costUsdTicks = 10^10 ticks por dólar)
//   signals.json           contagens (ferramentas, compactações, linhas), quando existir
// Não abre config.toml, auth, chaves, system_prompt.txt, chat_history.jsonl nem prompt_context.json.
// Arquivo rasgado ou grande demais vira "não deu para ler" — a sessão não some por causa de uma escrita no meio.
import { openSync, readSync, closeSync, fstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ActivityDescription } from '../../../shared/activity';
import { describePrompt, describeTool, maskSecrets, truncate } from '../../../shared/activity';
import { tr } from '../../../shared/i18n';
import type { TaskItem, TaskStatus } from '../../../shared/types';
import { basename } from '../../../shared/activity';

/** 1 dólar em ticks, como o grok grava `costUsdTicks` (docs: 10^10 ticks por USD). */
export const USD_TICKS = 10_000_000_000;
/** summary, usage, signals e active_sessions acima disto não são lidos (não são o formato esperado). */
const JSON_MAX = 1_048_576;
/** Quanto do fim de updates.jsonl entra no estado ao ver a sessão pela primeira vez. */
export const TAIL_BYTES = 256 * 1024;

type Rec = Record<string, unknown>;

function rec(v: unknown): Rec | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() && !v.includes('\0') ? v.trim() : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function int(v: unknown): number | undefined {
  const n = num(v);
  return n !== undefined && n >= 0 ? Math.floor(n) : undefined;
}

/** Lê um JSON pequeno. `undefined` = não existe, está vazio, rasgado ou grande demais. */
export function readJsonFile(path: string): unknown | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
  if (raw.length > JSON_MAX || !raw.trim()) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

export interface ActiveSession {
  sessionId: string;
  pid: number;
  cwd: string;
  /** Epoch ms, se o arquivo trouxe uma data. */
  openedAt?: number;
}

function timeOf(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) {
    // updates.jsonl grava segundos; um número grande demais já está em ms.
    return v > 1e12 ? v : v * 1000;
  }
  if (typeof v === 'string' && v.trim()) {
    const ms = Date.parse(v);
    return Number.isFinite(ms) ? ms : undefined;
  }
  return undefined;
}

/** Uma entrada de active_sessions.json. Campo a mais é ignorado; sem id, pid ou cwd, também. */
export function parseActiveSession(v: unknown): ActiveSession | undefined {
  const o = rec(v);
  if (!o) return undefined;
  const sessionId = str(o.session_id) ?? str(o.sessionId);
  const pid = int(o.pid);
  const cwd = str(o.cwd);
  if (!sessionId || pid === undefined || pid <= 0 || !cwd) return undefined;
  const openedAt = timeOf(o.opened_at ?? o.openedAt);
  return openedAt === undefined ? { sessionId, pid, cwd } : { sessionId, pid, cwd, openedAt };
}

/**
 * Lista de sessões abertas. `undefined` = o arquivo existe mas está rasgado (quem chama mantém a lista anterior).
 * Arquivo ausente = lista vazia (nenhuma sessão aberta).
 */
export function readActiveSessions(grokHome: string): ActiveSession[] | undefined {
  const path = join(grokHome, 'active_sessions.json');
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? [] : undefined;
  }
  if (!raw.trim()) return [];
  if (raw.length > JSON_MAX) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const out: ActiveSession[] = [];
  for (const item of parsed) {
    const s = parseActiveSession(item);
    if (s) out.push(s);
  }
  return out;
}

export interface GrokSummary {
  cwd?: string;
  title?: string;
  model?: string;
  /** "subagent" e "subagent_fork" são subagentes; "fork" e "worktree" continuam principais. */
  sessionKind?: string;
  parentSessionId?: string;
  createdAt?: number;
  branch?: string;
  agentName?: string;
}

function modelOf(v: unknown): string | undefined {
  const direct = str(v);
  if (direct) return direct.slice(0, 80);
  const o = rec(v);
  return str(o?.['0']) ?? str(o?.id);
}

/** Campos do summary.json que o escritório usa. Título: generated_title, senão session_summary. */
export function parseSummary(v: unknown): GrokSummary | undefined {
  const o = rec(v);
  if (!o) return undefined;
  const info = rec(o.info);
  const title = str(o.generated_title) ?? str(o.generatedTitle) ?? str(o.session_summary) ?? str(o.sessionSummary);
  const summary: GrokSummary = {};
  const cwd = str(info?.cwd) ?? str(o.cwd);
  if (cwd) summary.cwd = cwd;
  if (title) summary.title = truncate(title, 160);
  const model = modelOf(o.current_model_id ?? o.currentModelId);
  if (model) summary.model = model;
  const kind = str(o.session_kind) ?? str(o.sessionKind);
  if (kind) summary.sessionKind = kind;
  const parent = str(o.parent_session_id) ?? str(o.parentSessionId);
  if (parent) summary.parentSessionId = parent;
  const created = timeOf(o.created_at ?? o.createdAt);
  if (created !== undefined) summary.createdAt = created;
  const branch = str(o.head_branch) ?? str(o.headBranch);
  if (branch) summary.branch = branch.slice(0, 80);
  const agent = str(o.agent_name) ?? str(o.agentName);
  if (agent) summary.agentName = agent.slice(0, 60);
  return summary;
}

export function readSummary(sessionDir: string): GrokSummary | undefined {
  const parsed = readJsonFile(join(sessionDir, 'summary.json'));
  return parsed === undefined ? undefined : parseSummary(parsed);
}

export interface GrokUsage {
  tokensIn: number;
  tokensOut: number;
  /** Ausente quando o grok marcou o custo como parcial ou incompleto (não é uma conta fechada). */
  costUSD?: number;
}

/** `usage.json` → tokens do personagem. Custo só quando o arquivo diz que está completo. */
export function parseUsage(v: unknown): GrokUsage | undefined {
  const o = rec(v);
  const session = rec(o?.session);
  if (!session) return undefined;
  const input = int(session.inputTokens ?? session.input_tokens) ?? 0;
  const cached = int(session.cachedReadTokens ?? session.cached_read_tokens) ?? 0;
  const created = int(session.cacheCreationTokens ?? session.cache_creation_tokens) ?? 0;
  const output = int(session.outputTokens ?? session.output_tokens) ?? 0;
  const usage: GrokUsage = { tokensIn: input + cached + created, tokensOut: output };
  const partial = session.costIsPartial === true || session.cost_is_partial === true;
  const incomplete = session.usageIsIncomplete === true || session.usage_is_incomplete === true;
  const ticks = int(session.costUsdTicks ?? session.cost_usd_ticks);
  if (!partial && !incomplete && ticks !== undefined) usage.costUSD = ticks / USD_TICKS;
  return usage;
}

export function readUsage(sessionDir: string): GrokUsage | undefined {
  const parsed = readJsonFile(join(sessionDir, 'usage.json'));
  return parsed === undefined ? undefined : parseUsage(parsed);
}

export interface GrokSignals {
  toolCalls?: number;
  compactions?: number;
  linesAdded?: number;
  linesRemoved?: number;
}

export function parseSignals(v: unknown): GrokSignals {
  const o = rec(v) ?? {};
  const signals: GrokSignals = {};
  const tools = int(o.toolCallCount ?? o.tool_call_count);
  const compactions = int(o.compactionCount ?? o.compaction_count);
  const added = int(o.agentLinesAdded ?? o.agent_lines_added);
  const removed = int(o.agentLinesRemoved ?? o.agent_lines_removed);
  if (tools !== undefined) signals.toolCalls = tools;
  if (compactions !== undefined) signals.compactions = compactions;
  if (added !== undefined) signals.linesAdded = added;
  if (removed !== undefined) signals.linesRemoved = removed;
  return signals;
}

export function readSignals(sessionDir: string): GrokSignals {
  const parsed = readJsonFile(join(sessionDir, 'signals.json'));
  return parsed === undefined ? {} : parseSignals(parsed);
}

export interface ToolEffect {
  type: 'tool';
  at: number;
  id: string;
  /** true na abertura (`tool_call`); uma atualização não conta de novo. */
  started: boolean;
  open: boolean;
  desc: ActivityDescription;
}

export interface PromptEffect {
  type: 'prompt';
  at: number;
  text: string;
}

export interface TurnEndEffect {
  type: 'turn-end';
  at: number;
}

export interface PlanEffect {
  type: 'plan';
  tasks: TaskItem[];
}

export interface WorkingEffect {
  type: 'working';
  at: number;
}

export type UpdateEffect = ToolEffect | PromptEffect | TurnEndEffect | PlanEffect | WorkingEffect;

const TASK_STATUS: Readonly<Record<string, TaskStatus>> = {
  pending: 'pending',
  in_progress: 'in_progress',
  inprogress: 'in_progress',
  completed: 'completed',
};

function tasksOf(update: Rec): TaskItem[] | undefined {
  const entries = update.entries ?? update.todos;
  if (!Array.isArray(entries)) return undefined;
  const tasks: TaskItem[] = [];
  for (const item of entries) {
    const o = rec(item);
    const title = str(o?.content) ?? str(o?.title) ?? str(o?.text);
    if (!title) continue;
    const status = TASK_STATUS[(str(o?.status) ?? 'pending').toLowerCase()] ?? 'pending';
    tasks.push({ id: str(o?.id) ?? `t${tasks.length + 1}`, title: truncate(title, 160), status });
    if (tasks.length >= 40) break;
  }
  return tasks;
}

function inputOf(update: Rec): Rec {
  const raw = update.rawInput ?? update.raw_input;
  return rec(raw) ?? {};
}

function toolDesc(update: Rec): ActivityDescription {
  const kind = (str(update.kind) ?? '').toLowerCase();
  const input = inputOf(update);
  const path = str(input.path) ?? str(input.file_path) ?? str(input.filePath) ?? str(input.target_file);
  const command = str(input.command) ?? str(input.cmd);
  const title = str(update.title);
  if (kind === 'read') return describeTool('Read', { file_path: path });
  if (kind === 'edit') return describeTool('Edit', { file_path: path });
  if (kind === 'search') return describeTool('Grep', { pattern: str(input.pattern) ?? str(input.query) ?? title });
  if (kind === 'execute') return describeTool('Bash', { command: command || title || '', description: command ? title : undefined });
  if (kind === 'fetch') return describeTool('WebFetch', { url: str(input.url) ?? title });
  if (kind === 'delete') return { kind: 'edit', icon: '🗑️', text: path ? tr('Apagando {0}', [basename(path)]) : tr('Apagando um arquivo'), detail: path };
  if (kind === 'move') return { kind: 'edit', icon: '📦', text: path ? tr('Movendo {0}', [basename(path)]) : tr('Movendo um arquivo'), detail: path };
  if (kind === 'think') return { kind: 'think', icon: '💭', text: tr('Pensando') };
  if (title) return { kind: 'other', icon: '🔧', text: truncate(maskSecrets(title), 80) };
  return { kind: 'other', icon: '🔧', text: tr('Usando uma ferramenta') };
}

const OPEN_STATUS = new Set(['pending', 'in_progress', 'inprogress']);

/** Uma linha de updates.jsonl (envelope ou formato antigo) → efeito. Linha rasgada ou desconhecida = undefined. */
export function parseUpdateLine(line: string, fallbackAt: number): UpdateEffect | undefined {
  const trimmed = line.trim();
  if (!trimmed) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
  const o = rec(parsed);
  if (!o) return undefined;
  const at = timeOf(o.timestamp) ?? fallbackAt;
  const params = rec(o.params);
  const update = rec(params?.update) ?? rec(o.update) ?? (str(o.sessionUpdate) || str(o.session_update) ? o : undefined);
  if (!update) return undefined;
  const kind = (str(update.sessionUpdate) ?? str(update.session_update) ?? '').toLowerCase();
  if (!kind) return undefined;
  if (kind === 'turn_completed' || kind === 'turncompleted') return { type: 'turn-end', at };
  if (kind === 'user_message_chunk') {
    const content = update.content;
    const text = typeof content === 'string' ? content : (str(rec(content)?.text) ?? '');
    return { type: 'prompt', at, text };
  }
  if (kind === 'tool_call' || kind === 'tool_call_update') {
    const id = str(update.toolCallId) ?? str(update.tool_call_id) ?? 'tool';
    const status = (str(update.status) ?? (kind === 'tool_call' ? 'pending' : 'completed')).toLowerCase();
    return { type: 'tool', at, id, started: kind === 'tool_call', open: OPEN_STATUS.has(status), desc: toolDesc(update) };
  }
  if (kind === 'plan') {
    const tasks = tasksOf(update);
    return tasks ? { type: 'plan', tasks } : undefined;
  }
  if (kind === 'agent_thought_chunk' || kind === 'agent_message_chunk' || kind === 'auto_compact_started') return { type: 'working', at };
  return undefined;
}

/** Separa o texto lido em linhas completas e o resto (linha ainda sendo escrita, sem \\n). */
export function splitCompleteLines(text: string): { lines: string[]; rest: string } {
  const end = text.lastIndexOf('\n');
  if (end < 0) return { lines: [], rest: text };
  return { lines: text.slice(0, end).split('\n'), rest: text.slice(end + 1) };
}

export interface UpdateFold {
  /** working = turno aberto ou ferramenta em andamento; idle = o último fato foi o fim do turno (ou não houve turno). */
  status: 'working' | 'idle';
  activity?: { id: string; at: number; desc: ActivityDescription };
  tasks: TaskItem[];
  /** Ferramentas vistas neste trecho (o signals.json, quando existe, é que vale no total). */
  toolCalls: number;
}

/** Reduz efeitos já em ordem para o estado atual da sessão. */
export function foldEffects(effects: readonly UpdateEffect[]): UpdateFold {
  let status: 'working' | 'idle' = 'idle';
  let activity: UpdateFold['activity'];
  let tasks: TaskItem[] = [];
  let toolCalls = 0;
  const open = new Set<string>();
  for (const e of effects) {
    if (e.type === 'plan') {
      tasks = e.tasks;
      continue;
    }
    if (e.type === 'prompt') {
      status = 'working';
      activity = { id: `prompt:${e.at}`, at: e.at, desc: describePrompt(e.text || '…') };
      continue;
    }
    if (e.type === 'working') {
      status = 'working';
      continue;
    }
    if (e.type === 'turn-end') {
      open.clear();
      status = 'idle';
      continue;
    }
    if (e.started) toolCalls++;
    if (e.open) open.add(e.id);
    else open.delete(e.id);
    // Ferramenta no trecho, sem um fim de turno depois: o turno segue (o modelo continua depois da ferramenta).
    status = 'working';
    if (e.open) activity = { id: `tool:${e.id}`, at: e.at, desc: e.desc };
  }
  if (open.size > 0) status = 'working';
  return { status, activity, tasks, toolCalls };
}

export interface TailRead {
  /** Bytes já confirmados (não inclui a linha incompleta do fim). */
  offset: number;
  size: number;
  lines: string[];
}

/**
 * Lê de `offset` até o fim, devolvendo só linhas terminadas em \\n. `offset` maior que o arquivo (foi reescrito)
 * volta para o começo. Arquivo ausente = undefined.
 */
export function readNewLines(path: string, offset: number, maxBytes = TAIL_BYTES): TailRead | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    let from = offset;
    if (from < 0 || from > size) from = 0;
    const start = Math.max(from, size - maxBytes);
    const length = size - start;
    const buf = Buffer.alloc(length);
    if (length > 0) readSync(fd, buf, 0, length, start);
    const text = buf.toString('utf8');
    const { lines, rest } = splitCompleteLines(text);
    // Cortamos no meio do arquivo: a primeira linha do bloco pode estar pela metade. Uma linha JSONL começa com "{".
    const skipPartial = start > from && !/^\s*\{/.test(text);
    const complete = skipPartial ? lines.slice(1) : lines;
    return { offset: size - Buffer.byteLength(rest), size, lines: complete.filter((l) => l.trim()) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    return { offset, size: offset, lines: [] };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
