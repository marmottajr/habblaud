// Registro de uma execução do Paperclip (GET /heartbeat-runs/:id/log) em eventos para a janela "Execução" (modo equipe,
// specs/004-recentes-agenda-execucao/). Cada linha é JSON com `stream` e `chunk`; o chunk do adaptador é outro JSON
// (`acpx.*`). A saída das ferramentas nunca vira evento: só o nome e o estado.
import { maskSecrets } from './activity';
import type { RunEvent } from './types';

const TEXT_MAX = 4000;
const NAME_MAX = 200;
const NOTE_MAX = 500;
/** Eventos que a página guarda. */
export const RUN_EVENTS_MAX = 400;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const cut = (v: string, max: number) => {
  const t = maskSecrets(v);
  return t.length > max ? `${t.slice(0, max)}…` : t;
};
const parse = (line: string): Rec | undefined => {
  try {
    return rec(JSON.parse(line));
  } catch {
    return undefined;
  }
};

function event(line: Rec): RunEvent | undefined {
  const chunk = typeof line.chunk === 'string' ? line.chunk.trim() : '';
  if (!chunk) return undefined;
  // stderr pode trazer a saída de um comando ou o corpo de uma resposta: não vai à página.
  if (line.stream !== 'stdout') return undefined;
  const e = chunk.startsWith('{') ? parse(chunk) : undefined;
  if (!e) return chunk.startsWith('[paperclip]') ? { kind: 'note', text: cut(chunk.slice('[paperclip]'.length).trim(), NOTE_MAX) } : undefined;
  const id = typeof e.toolCallId === 'string' ? e.toolCallId : '';
  const name = typeof e.name === 'string' ? e.name : '';
  switch (e.type) {
    case 'acpx.text_delta':
      return typeof e.text === 'string' && e.text ? { kind: 'text', text: e.text } : undefined;
    case 'acpx.tool_call': {
      if (!id) return undefined;
      const status = e.status === 'completed' ? 'done' : e.status === 'failed' ? 'failed' : e.tag === 'tool_call' ? 'running' : undefined;
      // O nome descritivo ("Read /caminho") chega numa atualização sem estado; o texto da atualização é a saída.
      return { kind: 'tool', id, ...(name ? { name: cut(name, NAME_MAX) } : {}), ...(status ? { status } : {}) };
    }
    case 'acpx.result': {
      const text = typeof e.summary === 'string' && e.summary ? e.summary : typeof e.message === 'string' ? e.message : '';
      return text ? { kind: 'result', text: cut(text, TEXT_MAX) } : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * Eventos das linhas completas de `content` e quantos bytes elas ocupam (o resto é linha pela metade, lida no próximo
 * pedido).
 */
export function readRunLog(content: string): { events: RunEvent[]; consumed: number } {
  const end = content.lastIndexOf('\n') + 1;
  const events: RunEvent[] = [];
  for (const raw of content.slice(0, end).split('\n')) {
    const line = raw.trim() ? parse(raw) : undefined;
    const e = line && event(line);
    if (e) mergeRunEvents(events, [e]);
  }
  return { events, consumed: new TextEncoder().encode(content.slice(0, end)).length };
}

/** Junta eventos novos à lista: texto seguido vira um só e a ferramenta é atualizada pelo id. Guarda o final. */
export function mergeRunEvents(list: RunEvent[], more: RunEvent[]): RunEvent[] {
  for (const e of more) {
    const last = list.at(-1);
    // Texto seguido vira um só (mascarado de novo: um segredo pode vir partido em pedaços); passou do limite, outro.
    if (e.kind === 'text' && last?.kind === 'text' && last.text.length + e.text.length <= TEXT_MAX) {
      last.text = maskSecrets(last.text + e.text);
      continue;
    }
    if (e.kind === 'text') {
      list.push({ kind: 'text', text: cut(e.text, TEXT_MAX) });
      continue;
    }
    if (e.kind === 'tool') {
      const known = list.findLast((x): x is Extract<RunEvent, { kind: 'tool' }> => x.kind === 'tool' && x.id === e.id);
      if (known) {
        // O nome descritivo vem na atualização sem estado; as outras trazem o genérico ("Read File"), que só preenche.
        if (e.name && (e.status === undefined || !known.name)) known.name = e.name;
        // "Rodando" não volta depois de terminar.
        if (e.status && !(known.status && known.status !== 'running' && e.status === 'running')) known.status = e.status;
        continue;
      }
    }
    list.push({ ...e });
  }
  if (list.length > RUN_EVENTS_MAX) list.splice(0, list.length - RUN_EVENTS_MAX);
  return list;
}
