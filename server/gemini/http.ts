// Eventos dos hooks do Gemini CLI e do Google Antigravity (mod/habblaud-gemini/hook.mjs, que npm run gemini:install
// acrescenta em <GEMINI_HOME>/settings.json e <GEMINI_HOME>/config/hooks.json): chegam aqui com a conta e vão para
// a fonte do Gemini (GeminiLive), atualizando o agente ao vivo. Os eventos só observam (não decidem permissões), mas
// só valem vindos do próprio computador (trava conferida em http/app.ts).
//
//   POST /api/gemini/events   (hook)   {account?, geminiHome?, event: <stdin do hook>}: 200 {ok}
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isAbsolute, resolve } from 'node:path';
import type { AccountEntry } from '../accounts/service';
import { HttpError, readJson, sendJson } from '../http/app';
import { errMsg, log } from '../log';
import type { GeminiLive } from '../sources/gemini/live';
import { tr } from '../../shared/i18n';

type Rec = Record<string, unknown>;

export interface GeminiHookEvent {
  /** Conta calculada pelo hook (basename do GEMINI_CLI_HOME). */
  account?: string;
  /** Pasta GEMINI_CLI_HOME da sessão, no computador onde o hook roda. */
  geminiHome?: string;
  /** O stdin do hook (hook_event_name/hookEventName, session_id/conversationId...). */
  event: Rec;
}

function rec(v: unknown): Rec | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;
}

function shortStr(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined;
}

/** Corpo de POST /api/gemini/events. Sem `event` com hook_event_name (Gemini CLI) ou hookEventName (Antigravity): 400. */
export function parseGeminiEvent(raw: unknown): GeminiHookEvent {
  const r = rec(raw);
  const event = rec(r?.event);
  const hasEventName = typeof event?.hook_event_name === 'string' || typeof event?.hookEventName === 'string';
  if (!r || !event || !hasEventName) throw new HttpError(400, 'esperado {account?, geminiHome?, event: <JSON do hook do Gemini>}');
  const out: GeminiHookEvent = { event };
  const account = shortStr(r.account, 200);
  const geminiHome = shortStr(r.geminiHome, 4_096);
  if (account) out.account = account;
  if (geminiHome) out.geminiHome = geminiHome;
  return out;
}

/** Conta do Gemini de um evento do hook: pela pasta do host (`configDir`) ou pela montada (`dir`); senão o basename. */
export function geminiAccountOf(entries: readonly AccountEntry[], account: string | undefined, geminiHome: string | undefined): string | undefined {
  if (geminiHome && isAbsolute(geminiHome)) {
    const abs = resolve(geminiHome);
    const e = entries.find((x) => resolve(x.detected.configDir) === abs || resolve(x.dir) === abs);
    if (e) return e.id;
  }
  return account;
}

/** Trata POST /api/gemini/events (método e Host já conferidos). `ok` = a fonte do Gemini aproveitou o evento. */
export async function handleGeminiEvent(
  req: IncomingMessage,
  res: ServerResponse,
  deps: { live?: GeminiLive; entries: () => readonly AccountEntry[] },
): Promise<void> {
  const body = parseGeminiEvent(await readJson(req));
  let ok = false;
  if (deps.live) {
    try {
      ok = deps.live.applyHookEvent(geminiAccountOf(deps.entries(), body.account, body.geminiHome), body.event) === true;
    } catch (err) {
      log.warnOnce(`gemini-event:${errMsg(err)}`, tr('Eventos do Gemini: falha ao aplicar um evento ({0}).', [errMsg(err)]));
    }
  }
  sendJson(res, 200, { ok });
}
