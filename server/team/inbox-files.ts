// Anexos das pendências: o que se pode mostrar no navegador e o que se aceita enviar (specs/003-pendencias/plan.md).
// O arquivo vem do Paperclip (ou de um agente): nunca é executado como página do escritório.
import { createHash } from 'node:crypto';
import { tr } from '../../shared/i18n';
import { FILE_BYTES_MAX, FILES_BYTES_MAX, FILES_MAX } from '../../shared/inbox-files';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const ATTACHMENT_ID = new RegExp(`^${UUID}$`);

const starts = (hex: string) => (b: Buffer) => b.subarray(0, hex.length / 2).toString('hex') === hex;
const at = (offset: number, text: string) => (b: Buffer) => b.subarray(offset, offset + text.length).toString('latin1') === text;

/** Tipos que abrem no navegador, cada um com a conferência do começo do arquivo. */
const INLINE: Record<string, (b: Buffer) => boolean> = {
  'image/png': starts('89504e47'),
  'image/jpeg': starts('ffd8ff'),
  'image/gif': at(0, 'GIF8'),
  'image/webp': at(8, 'WEBP'),
  'application/pdf': at(0, '%PDF-'),
  'video/mp4': at(4, 'ftyp'),
  'audio/mp4': at(4, 'ftyp'),
  'video/webm': starts('1a45dfa3'),
  'audio/webm': starts('1a45dfa3'),
  'audio/ogg': at(0, 'OggS'),
  'audio/wav': at(8, 'WAVE'),
  'audio/mpeg': (b) => at(0, 'ID3')(b) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0),
};

const bare = (type: string | undefined) => (type ?? '').split(';')[0].trim().toLowerCase();
export const opensInBrowser = (type: string | undefined): boolean => Object.hasOwn(INLINE, bare(type));

/** Cabeçalhos da resposta com o arquivo. */
export function fileHeaders(name: string, type: string | undefined, bytes: Buffer, download: boolean): Record<string, string> {
  const kind = bare(type);
  const inline = !download && Object.hasOwn(INLINE, kind) && INLINE[kind](bytes);
  return {
    'Content-Type': inline ? kind : 'application/octet-stream',
    'Content-Length': String(bytes.length),
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(cleanName(name)).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    // O leitor de PDF do navegador não abre dentro de sandbox.
    ...(kind === 'application/pdf' && inline ? {} : { 'Content-Security-Policy': "sandbox; default-src 'none'" }),
  };
}

export function cleanName(name: unknown): string {
  const last = String(name ?? '').split(/[\\/]/).pop() ?? '';
  // Corte por caracteres inteiros: meio par UTF-16 derruba o encodeURIComponent.
  return Array.from(last.replace(/[\u0000-\u001f\u007f"]/g, '').replace(/\p{Surrogate}/gu, '').trim()).slice(-150).join('') || tr('arquivo');
}

export interface Upload {
  name: string;
  type: string;
  bytes: Buffer;
  sha: string;
}

/** Os arquivos do pedido; undefined = passou de algum limite ou veio malformado. */
export function uploadsFrom(raw: unknown): Upload[] | undefined {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > FILES_MAX) return undefined;
  const out: Upload[] = [];
  let total = 0;
  for (const f of raw as { name?: unknown; type?: unknown; data?: unknown }[]) {
    if (!f || typeof f.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(f.data)) return undefined;
    const bytes = Buffer.from(f.data, 'base64');
    total += bytes.length;
    if (!bytes.length || bytes.length > FILE_BYTES_MAX || total > FILES_BYTES_MAX) return undefined;
    const type = bare(typeof f.type === 'string' ? f.type : '');
    out.push({ name: cleanName(f.name), type: /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : 'application/octet-stream', bytes, sha: createHash('sha256').update(bytes).digest('hex') });
  }
  return out;
}

/** Anexos citados no texto como link do Paperclip; o texto devolvido fica só com o nome. */
export function linkedFiles(source: string, found: Map<string, string>): string {
  const link = new RegExp(`!?\\[([^\\]\\n]{0,200})\\]\\(/api/attachments/(${UUID})/content[^)\\s]*\\)`, 'g');
  return source.replace(link, (_all, label: string, id: string) => {
    if (!found.has(id)) found.set(id, label);
    return label;
  });
}
