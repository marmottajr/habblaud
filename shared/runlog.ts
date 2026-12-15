// Registro de uma execução do Paperclip (GET /heartbeat-runs/:id/log) em eventos para a janela "Execução" (modo equipe,
// specs/004-recentes-agenda-execucao/). Cada linha é JSON com `stream` e `chunk`; o chunk do adaptador é outro JSON
// (`acpx.*`). A saída das ferramentas nunca vira evento: só o nome e o estado.
import { maskSecrets } from './activity';
import type { RunEvent } from './types';

const TEXT_MAX = 4000;
const NAME_MAX = 200;
const NOTE_MAX = 500;
/** Texto do fim que espera o próximo pedido (caracteres); acima disso vai assim mesmo. */
const HOLD_MAX = 2000;
/** Sem linha nova há esse tempo, o texto do fim vai assim mesmo (ms). */
const HOLD_MS = 10_000;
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
 * pedido). O texto seguido é juntado e mascarado inteiro antes de virar blocos de `TEXT_MAX`: um segredo partido em
 * pedaços é reconhecido. Com a execução em andamento (`final` falso), o texto recente do fim espera o próximo pedido
 * (até `HOLD_MAX` caracteres ou `HOLD_MS` sem linha nova), pelo mesmo motivo.
 */
export function readRunLog(content: string, opts: { final?: boolean; now?: number } = {}): { events: RunEvent[]; consumed: number } {
  const encoder = new TextEncoder();
  const read: { e?: RunEvent; end: number; ts: number }[] = [];
  let bytes = 0;
  for (const raw of content.slice(0, content.lastIndexOf('\n') + 1).split('\n').slice(0, -1)) {
    bytes += encoder.encode(`${raw}\n`).length;
    const line = raw.trim() ? parse(raw) : undefined;
    read.push({ e: (line && event(line)) || undefined, end: bytes, ts: Date.parse(typeof line?.ts === 'string' ? line.ts : '') });
  }
  let take = read.length;
  if (!opts.final) {
    let i = read.length;
    let held = 0;
    for (; i > 0 && read[i - 1].e?.kind !== 'tool' && read[i - 1].e?.kind !== 'result' && read[i - 1].e?.kind !== 'note'; i--) {
      const e = read[i - 1].e;
      if (e?.kind === 'text') held += e.text.length;
    }
    // O prazo conta da última linha de texto: linhas que não aparecem (stderr, ignoradas) não o renovam.
    const last = read.slice(i).findLast((r) => r.e?.kind === 'text')?.ts ?? NaN;
    const recent = opts.now === undefined || !Number.isFinite(last) || opts.now - last < HOLD_MS;
    // ponytail: um segredo que cruza a soltura (mais de HOLD_MAX de texto seguido) ainda sai partido; raro.
    if (held > 0 && held < HOLD_MAX && recent) take = i;
  }
  const events: RunEvent[] = [];
  let text = '';
  const flush = () => {
    const masked = maskSecrets(text);
    for (let i = 0; i < masked.length; ) {
      // Não parte um par substituto (emoji) entre dois blocos.
      let end = Math.min(i + TEXT_MAX, masked.length);
      if (end < masked.length && /[\uD800-\uDBFF]/.test(masked[end - 1])) end--;
      events.push({ kind: 'text', text: masked.slice(i, end) });
      i = end;
    }
    text = '';
  };
  for (const r of read.slice(0, take)) {
    if (!r.e) continue;
    if (r.e.kind === 'text') {
      text += r.e.text;
      continue;
    }
    // Atualização de ferramenta já mostrada não separa o texto: o trecho continua um só para a máscara.
    const e = r.e;
    if (e.kind === 'tool' && events.some((x) => x.kind === 'tool' && x.id === e.id)) {
      mergeRunEvents(events, [e]);
      continue;
    }
    flush();
    mergeRunEvents(events, [e]);
  }
  flush();
  if (events.length > RUN_EVENTS_MAX) events.splice(0, events.length - RUN_EVENTS_MAX);
  return { events, consumed: take ? read[take - 1].end : 0 };
}

/** Junta eventos novos à lista: texto seguido vira um só e a ferramenta é atualizada pelo id. Guarda o final. */
export function mergeRunEvents(list: RunEvent[], more: RunEvent[]): RunEvent[] {
  for (const e of more) {
    const last = list.at(-1);
    // Blocos já mascarados (readRunLog): texto seguido vira um só; passou do limite, outro bloco.
    if (e.kind === 'text' && last?.kind === 'text' && last.text.length + e.text.length <= TEXT_MAX) {
      last.text += e.text;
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
