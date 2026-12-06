// Terminal do Gemini (Google Antigravity e Gemini CLI): converte as linhas dos transcripts em TerminalEntry
// (prompts, respostas, raciocínio, chamadas de ferramenta e resultados), com segredos mascarados e textos truncados
// pelas mesmas regras do terminal do Claude Code (sources/terminal.ts).
//
// Aceita:
// - Google Antigravity `transcript.jsonl` (USER_INPUT, PLANNER_RESPONSE, GENERIC, ERROR_MESSAGE);
// - Gemini CLI `session-*.jsonl` (metadados + mensagens `user` / `gemini` / `error`);
// - Gemini CLI legado `session-*.json` (mesmo quando indentado em várias linhas).
import type { TerminalEntry } from '../../../shared/types';
import {
  INPUT_MAX,
  marked,
  oneLine,
  prepare,
  RESULT_MAX,
  RESULT_MAX_LINES,
  TEXT_MAX,
  THINKING_MAX,
  TITLE_ARG_MAX,
  type TerminalParser,
} from '../terminal';
import { extractToolPath, geminiContentText } from './session';
import { tr } from '../../../shared/i18n';

type Rec = Record<string, unknown>;

const SEEN_MAX = 20_000;
const JSON_BUF_MAX = 2 * 1024 * 1024;

function rec(v: unknown): Rec | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

function toMs(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v < 1e12 ? Math.round(v * 1000) : Math.round(v);
  if (typeof v !== 'string') return undefined;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : t;
}

function toolTitle(name: string, args: Rec): string {
  const cmd = str(args.CommandLine) ?? str(args.command);
  const path = extractToolPath(args);
  const query = str(args.query) ?? str(args.Query) ?? str(args.pattern) ?? str(args.url) ?? str(args.Url);
  const arg = cmd ?? path ?? query;
  if (!arg) return name;
  const shown = oneLine(arg, TITLE_ARG_MAX, false);
  return shown ? `${name}(${shown})` : name;
}

function toolInputView(args: Rec): { input?: string; inputKind?: 'command' | 'json' } {
  const cmd = str(args.CommandLine) ?? str(args.command);
  if (cmd) {
    const text = marked(prepare(cmd, INPUT_MAX, Infinity, false));
    return text ? { input: text, inputKind: 'command' } : {};
  }
  if (!Object.keys(args).length) return {};
  try {
    const json = JSON.stringify(args, null, 2);
    const text = marked(prepare(json, INPUT_MAX, Infinity, false));
    return text ? { input: text, inputKind: 'json' } : {};
  } catch {
    return {};
  }
}

function stringifyResult(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (Array.isArray(raw)) return geminiContentText(raw);
  const o = rec(raw);
  if (o) {
    if (typeof o.output === 'string') return o.output;
    if (typeof o.text === 'string') return o.text;
    if (Array.isArray(o.content)) return geminiContentText(o.content);
    try {
      return JSON.stringify(o, null, 2);
    } catch {
      return '';
    }
  }
  return '';
}

class GeminiTerminalParser implements TerminalParser {
  private out: TerminalEntry[] = [];
  private readonly seen = new Set<string>();
  private lastAt?: number;
  private seq = 0;
  /** Acumulador para arquivos `session-*.json` legados formatados em múltiplas linhas. */
  private jsonBuf = '';
  private lastToolId?: string;

  push(line: string): TerminalEntry[] {
    this.out = [];
    try {
      this.feed(line);
    } catch {
      // Linha inválida: segue o baile.
    }
    return this.out;
  }

  private emit(e: TerminalEntry): void {
    if (this.seen.has(e.id)) return;
    this.seen.add(e.id);
    if (this.seen.size > SEEN_MAX) this.seen.delete(this.seen.values().next().value as string);
    this.out.push(e);
  }

  private feed(raw: string): void {
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (this.jsonBuf) {
      this.jsonBuf += `\n${raw}`;
      if (this.jsonBuf.length > JSON_BUF_MAX) {
        this.jsonBuf = '';
        return;
      }
      try {
        const parsed = JSON.parse(this.jsonBuf);
        this.jsonBuf = '';
        this.handleObject(rec(parsed));
      } catch {
        // Ainda faltam linhas para fechar o JSON.
      }
      return;
    }
    try {
      this.handleObject(rec(JSON.parse(trimmed)));
    } catch {
      if (trimmed.startsWith('{')) this.jsonBuf = trimmed;
    }
  }

  private handleObject(j: Rec | undefined): void {
    if (!j) return;
    // Monolítico legado (`session-*.json`)
    if (Array.isArray(j.messages)) {
      const start = toMs(j.startTime);
      if (start !== undefined) this.lastAt = start;
      for (const m of j.messages) {
        const mo = rec(m);
        if (mo) this.handleGeminiCliMessage(mo);
      }
      return;
    }
    const type = str(j.type);
    if (typeof j.step_index === 'number' || (type && /^(USER_INPUT|PLANNER_RESPONSE|GENERIC|SYSTEM_MESSAGE|EPHEMERAL_MESSAGE|ERROR_MESSAGE|CHECKPOINT)$/.test(type))) {
      this.handleAntigravity(j);
      return;
    }
    if (type === 'user' || type === 'gemini' || type === 'info' || type === 'error') {
      this.handleGeminiCliMessage(j);
    }
  }

  private handleAntigravity(j: Rec): void {
    const ts = toMs(j.created_at);
    if (ts !== undefined) this.lastAt = ts;
    const at = ts ?? this.lastAt ?? Date.now();
    const key = typeof j.step_index === 'number' ? `s${j.step_index}` : `l${++this.seq}`;
    const type = str(j.type) ?? '';

    if (type === 'USER_INPUT') {
      const raw = str(j.content);
      if (!raw) return;
      const text = marked(prepare(raw, TEXT_MAX));
      if (text) this.emit({ kind: 'user', id: `${key}:u`, at, text });
      return;
    }

    if (type === 'PLANNER_RESPONSE') {
      const thinking = str(j.thinking);
      if (thinking) {
        const text = marked(prepare(thinking, THINKING_MAX, Infinity, false));
        this.emit({ kind: 'thinking', id: `${key}:th`, at, ...(text ? { text } : {}) });
      }
      const calls = Array.isArray(j.tool_calls) ? j.tool_calls : [];
      calls.forEach((rawCall, idx) => {
        const tc = rec(rawCall);
        const name = str(tc?.name);
        if (!name) return;
        const args = rec(tc?.args) ?? {};
        const id = `${key}:t${idx}`;
        this.lastToolId = id;
        const view = toolInputView(args);
        this.emit({
          kind: 'tool',
          id,
          at,
          tool: name,
          title: toolTitle(name, args),
          ...(view.input ? { input: view.input, inputKind: view.inputKind } : {}),
        });
      });
      const content = str(j.content);
      if (content) {
        const text = marked(prepare(content, TEXT_MAX, Infinity, false));
        if (text) this.emit({ kind: 'assistant', id: `${key}:a`, at, text });
      }
      return;
    }

    if (type === 'GENERIC') {
      const content = str(j.content);
      const err = str(j.error);
      if (!content && !err) return;
      const p = prepare(err ?? content ?? '', RESULT_MAX, RESULT_MAX_LINES, false);
      if (this.lastToolId) {
        this.emit({
          kind: 'result',
          id: `${key}:r`,
          at,
          toolUseId: this.lastToolId,
          text: p.text,
          ...(err || j.status === 'ERROR' ? { error: true } : {}),
          ...(p.truncated ? { truncated: true } : {}),
        });
      }
      return;
    }

    if (type === 'ERROR_MESSAGE') {
      const err = str(j.error) ?? str(j.content) ?? tr('Erro no agente');
      this.emit({ kind: 'system', id: `${key}:e`, at, text: oneLine(err, 200), level: 'error' });
    }
  }

  private handleGeminiCliMessage(j: Rec): void {
    const ts = toMs(j.timestamp);
    if (ts !== undefined) this.lastAt = ts;
    const at = ts ?? this.lastAt ?? Date.now();
    const key = str(j.id) ?? `m${++this.seq}`;
    const type = str(j.type);

    if (type === 'user') {
      const raw = geminiContentText(j.displayContent ?? j.content);
      if (!raw) return;
      const text = marked(prepare(raw, TEXT_MAX));
      if (text) this.emit({ kind: 'user', id: `${key}:u`, at, text });
      return;
    }

    if (type === 'gemini') {
      const thoughts = Array.isArray(j.thoughts) ? j.thoughts : [];
      if (thoughts.length) {
        const thoughtText = thoughts
          .map((t) => {
            const o = rec(t);
            return [str(o?.subject), str(o?.description)].filter(Boolean).join(': ');
          })
          .filter(Boolean)
          .join('\n');
        const text = thoughtText ? marked(prepare(thoughtText, THINKING_MAX, Infinity, false)) : undefined;
        this.emit({ kind: 'thinking', id: `${key}:th`, at, ...(text ? { text } : {}) });
      }
      const calls = Array.isArray(j.toolCalls) ? j.toolCalls : [];
      calls.forEach((rawCall, idx) => {
        const tc = rec(rawCall);
        const name = str(tc?.name);
        if (!name) return;
        const args = rec(tc?.args) ?? rec(tc?.input) ?? {};
        const toolId = str(tc?.id) ?? `${key}:t${idx}`;
        const view = toolInputView(args);
        this.emit({
          kind: 'tool',
          id: toolId,
          at,
          tool: name,
          title: toolTitle(name, args),
          ...(view.input ? { input: view.input, inputKind: view.inputKind } : {}),
        });
        const resRaw = tc?.result ?? tc?.output ?? tc?.resultDisplay;
        if (resRaw !== undefined && resRaw !== null) {
          const rawText = stringifyResult(resRaw);
          if (rawText) {
            const p = prepare(rawText, RESULT_MAX, RESULT_MAX_LINES, false);
            this.emit({
              kind: 'result',
              id: `${toolId}:r`,
              at,
              toolUseId: toolId,
              text: p.text,
              ...(str(tc?.status)?.toLowerCase() === 'error' ? { error: true } : {}),
              ...(p.truncated ? { truncated: true } : {}),
            });
          }
        }
      });
      const content = geminiContentText(j.content);
      if (content) {
        const text = marked(prepare(content, TEXT_MAX, Infinity, false));
        if (text) this.emit({ kind: 'assistant', id: `${key}:a`, at, text });
      }
      return;
    }

    if (type === 'error' || type === 'info') {
      const text = geminiContentText(j.content);
      if (text) this.emit({ kind: 'system', id: `${key}:s`, at, text: oneLine(text, 200), level: type === 'error' ? 'error' : 'info' });
    }
  }
}

export function createGeminiTerminalParser(): TerminalParser {
  return new GeminiTerminalParser();
}
