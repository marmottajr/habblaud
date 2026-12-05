// Caminhos das sessões do Grok Build (CLI `grok`, pasta ~/.grok ou GROK_HOME).
// O nome da pasta do projeto é o cwd em percent-encoding (o mesmo de `urlencoding` do Rust: tudo fora de
// A–Z a–z 0–9 - _ . ~ vira %HH). Acima de 255 bytes o grok usa um slug com hash e grava o cwd num arquivo `.cwd`;
// aqui não recalculamos o hash (sem dependência): a sessão ativa é achada varrendo `sessions/*/<id>/`.
// Nada desta pasta abre config, auth ou chaves.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Teto de um nome de pasta (APFS, ext4, NTFS). */
export const MAX_DIRNAME_BYTES = 255;

const UNRESERVED = /[A-Za-z0-9._~-]/;

/** Id de sessão que pode ser um componente de caminho (sem barra, sem `..`). */
export const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Percent-encoding de uma string UTF-8, no formato do `encode_cwd_dirname` do grok. */
export function encodeCwd(cwd: string): string {
  let out = '';
  for (const byte of Buffer.from(cwd, 'utf8')) {
    const ch = String.fromCharCode(byte);
    out += UNRESERVED.test(ch) ? ch : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

/**
 * Nome da pasta do cwd quando cabe em 255 bytes. `undefined` = o grok gravou a forma com hash; quem chama varre
 * `sessions/` e lê `.cwd`.
 */
export function encodeCwdDirname(cwd: string): string | undefined {
  const encoded = encodeCwd(cwd);
  return Buffer.byteLength(encoded) <= MAX_DIRNAME_BYTES ? encoded : undefined;
}

/** Desfaz o percent-encoding. Lança se a sequência for inválida. */
export function decodePercent(name: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < name.length; i++) {
    if (name[i] !== '%') {
      bytes.push(name.charCodeAt(i));
      continue;
    }
    const hex = name.slice(i + 1, i + 3);
    if (!/^[0-9A-Fa-f]{2}$/.test(hex)) throw new Error('percent');
    bytes.push(Number.parseInt(hex, 16));
    i += 2;
  }
  return Buffer.from(bytes).toString('utf8');
}

/**
 * Cwd recuperado do nome da pasta, quando o nome é o percent-encoding de um caminho absoluto (Unix `/…`, Windows
 * `C:\…` ou `C:/…`, UNC `\\…`). A forma com hash não decodifica: devolve undefined e o `.cwd` é que vale.
 */
export function decodeCwdName(name: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodePercent(name);
  } catch {
    return undefined;
  }
  if (decoded.startsWith('/') || decoded.startsWith('\\\\') || decoded.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(decoded)) return decoded;
  return undefined;
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** A pasta da sessão tem `summary.json`? (é o que o grok exige para a sessão existir de verdade). */
export function hasSummary(dir: string): boolean {
  return isFile(join(dir, 'summary.json'));
}

/**
 * Pasta `<grokHome>/sessions/<cwd>/<id>` da sessão. Primeiro o nome codificado; se não existir (cwd longo, ou o
 * cwd do registro não bater com o da pasta), a primeira pasta `sessions/<nome>/<id>` que tenha `summary.json`.
 */
export function findSessionDir(grokHome: string, sessionId: string, cwd: string): string | undefined {
  if (!SESSION_ID_RE.test(sessionId)) return undefined;
  const sessions = join(grokHome, 'sessions');
  const encoded = encodeCwdDirname(cwd);
  if (encoded) {
    const direct = join(sessions, encoded, sessionId);
    if (hasSummary(direct)) return direct;
  }
  let names: string[];
  try {
    names = readdirSync(sessions);
  } catch {
    return undefined;
  }
  for (const name of names) {
    if (name === '.' || name === '..' || name.includes('/') || name.includes('\\')) continue;
    const dir = join(sessions, name, sessionId);
    if (hasSummary(dir)) return dir;
  }
  return undefined;
}

/** Cwd gravado em `.cwd` (pastas com hash). Vazio ou ilegível = undefined. Não segue caminho fora da pasta. */
export function readCwdMarker(cwdDir: string): string | undefined {
  try {
    const text = readFileSync(join(cwdDir, '.cwd'), 'utf8').trim();
    return text && !text.includes('\0') ? text : undefined;
  } catch {
    return undefined;
  }
}

/** A pasta existe e é diretório? */
export function dirExists(p: string): boolean {
  return isDir(p);
}
