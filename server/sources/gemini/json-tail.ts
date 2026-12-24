// Leitura do formato legado do Gemini CLI (`session-*.json`): um documento JSON único, regravado inteiro a cada mudança
// e sem quebra de linha no fim. O FileTail, feito para arquivos que só crescem, não serve para ele. Aqui o documento é
// lido e interpretado uma vez por mudança e sai no formato do JSONL: uma linha de cabeçalho e uma por mensagem.
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import type { TailRead, TranscriptTail } from '../tail';

type Rec = Record<string, unknown>;

/** Teto de um `session-*.json`: acima disso o arquivo é ignorado (precisa ser lido inteiro). */
export const MAX_JSON_SESSION_BYTES = 16 * 1024 * 1024;

function rec(v: unknown): Rec | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;
}

/** Uma linha já entregue: o id da mensagem e o resumo do conteúdo (guardar o texto dobraria a memória). */
interface Sent {
  id: string;
  digest: string;
}

/**
 * Cabeçalho e mensagens do documento, na ordem. Mensagem sem `id` ganha a posição dela, e sem `timestamp`, o da
 * anterior: assim reler o arquivo não a transforma em outra.
 */
function linesOf(doc: Rec): Array<{ id: string; line: string }> {
  const { messages, ...head } = doc;
  const out = [{ id: '', line: JSON.stringify(head) }];
  let last: unknown = doc.startTime;
  (Array.isArray(messages) ? messages : []).forEach((raw, i) => {
    const m = rec(raw);
    if (!m) return;
    const id = typeof m.id === 'string' && m.id.trim() ? m.id : `#${i}`;
    last = m.timestamp ?? last;
    out.push({ id, line: JSON.stringify({ ...m, id, ...(last !== undefined ? { timestamp: last } : {}) }) });
  });
  return out;
}

export class GeminiJsonTail implements TranscriptTail {
  private signature = '';
  private sent: Sent[] = [];
  /** Quanto do fim do documento a próxima leitura entrega (ver seekTail). */
  private window = Infinity;

  constructor(readonly path: string) {}

  /** A próxima leitura recomeça: o documento é lido inteiro, mas só saem as mensagens dos últimos `maxBytes` dele. */
  seekTail(maxBytes: number): number {
    this.signature = '';
    this.sent = [];
    this.window = maxBytes;
    try {
      return Math.max(0, statSync(this.path).size - maxBytes);
    } catch {
      return 0;
    }
  }

  /**
   * As linhas a partir da primeira mensagem nova ou alterada (nada, se o arquivo não mudou). `reset`: as mensagens já
   * entregues não são mais o começo do documento (conversa rebobinada ou trocada), e a leitura recomeçou.
   */
  read(): TailRead {
    const none: TailRead = { lines: [], reset: false, missing: false, more: false };
    let raw: string;
    try {
      const st = statSync(this.path);
      const signature = `${st.ino}:${st.mtimeMs}:${st.size}`;
      if (signature === this.signature) return none;
      this.signature = signature;
      if (st.size > MAX_JSON_SESSION_BYTES) return none;
      raw = readFileSync(this.path, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { ...none, missing: true };
      this.signature = '';
      throw err;
    }
    let doc: Rec | undefined;
    try {
      doc = rec(JSON.parse(raw));
    } catch {
      return none; // Pego no meio de uma gravação: o fim dela muda a assinatura, e o arquivo é lido de novo.
    }
    if (!doc) return none;

    const all = linesOf(doc);
    const next = all.map(({ id, line }) => ({ id, digest: createHash('sha1').update(line).digest('base64') }));
    const reset = this.sent.length > next.length || this.sent.some((s, i) => s.id !== next[i].id);
    const before = reset ? [] : this.sent;
    this.sent = next;
    // O cabeçalho (índice 0) muda a cada gravação (`lastUpdated`) e não conta para achar a primeira mensagem alterada.
    let first = 1;
    while (first < before.length && before[first].digest === next[first].digest) first++;
    const lines = all.slice(this.startOf(all, raw.length, first)).map((l) => l.line);
    this.window = Infinity;
    if (before[0]?.digest !== next[0].digest) lines.unshift(all[0].line);
    return { lines, reset, missing: false, more: false };
  }

  /** Índice da primeira linha a entregar: `first`, ou mais adiante quando o documento passa da janela. */
  private startOf(all: ReadonlyArray<{ line: string }>, docLength: number, first: number): number {
    if (docLength <= this.window) return first;
    // As linhas saem sem a indentação do documento: a janela encolhe na mesma proporção.
    let left = this.window * (all.reduce((n, l) => n + l.line.length, 0) / docLength);
    let i = all.length;
    while (i > first && (left -= all[i - 1].line.length) >= 0) i--;
    return i;
  }
}
