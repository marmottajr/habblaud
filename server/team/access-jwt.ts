// Validação do JWT do Cloudflare Access (cabeçalho Cf-Access-Jwt-Assertion) do modo equipe, só com node:crypto.
//
// Regras (specs/001-modo-central-equipe/research.md R2 e a revisão do plano): 3 segmentos base64url; assinatura
// RS256 conferida sobre os bytes originais "header.payload"; `kid` de uma chave do time; `iss` igual ao configurado;
// `aud` (texto ou lista) contendo o AUD da aplicação; `exp`/`nbf` numéricos com folga de 60 s; `email` presente;
// `type`, quando vier, igual a "app". Qualquer dúvida = recusa (falha fecha).
//
// Chaves: buscadas em https://<time>/cdn-cgi/access/certs, guardadas em memória, renovadas a cada 1 h e quando chega
// um `kid` desconhecido (no máximo uma busca por minuto). Resposta ruim nunca apaga o cache bom; cache vazio sem
// conseguir buscar = recusa.
import { createPublicKey, verify, type KeyObject } from 'node:crypto';

const SKEW_S = 60;
const REFRESH_MS = 60 * 60_000;
const MIN_FETCH_GAP_MS = 60_000;
const FETCH_TIMEOUT_MS = 5_000;
const MAX_CERTS_BYTES = 64 * 1024;
const MAX_TOKEN_LENGTH = 8 * 1024;
const B64URL = /^[A-Za-z0-9_-]+$/;

export interface AccessIdentity {
  email: string;
  /** Validade do token (epoch s): a transmissão ao vivo fecha nesse instante. */
  exp: number;
}

export type VerifyResult = { ok: true; identity: AccessIdentity } | { ok: false; reason: string };

export type FetchCerts = (url: string, signal: AbortSignal) => Promise<string>;

export interface AccessVerifierOptions {
  /** Domínio do time, ex.: "meutime.cloudflareaccess.com" (sem https://). */
  teamDomain: string;
  /** AUD tag da aplicação no Access. */
  aud: string;
  now?: () => number;
  fetchCerts?: FetchCerts;
}

type Rec = Record<string, unknown>;

function decodeJson(segment: string): Rec | undefined {
  try {
    const v: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;
  } catch {
    return undefined;
  }
}

async function defaultFetchCerts(url: string, signal: AbortSignal): Promise<string> {
  const res = await fetch(url, { signal, redirect: 'error' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_CERTS_BYTES) throw new Error('resposta grande demais');
  return text;
}

/** Lê as chaves RSA de um JWKS; devolve undefined se o formato não servir (nada de chave parcial). */
export function parseJwks(text: string): Map<string, KeyObject> | undefined {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return undefined;
  }
  const keys = (j as Rec | null)?.keys;
  if (!Array.isArray(keys)) return undefined;
  const out = new Map<string, KeyObject>();
  for (const k of keys) {
    const r = k as Rec;
    if (!r || r.kty !== 'RSA' || typeof r.kid !== 'string' || typeof r.n !== 'string' || typeof r.e !== 'string') continue;
    try {
      out.set(r.kid, createPublicKey({ key: { kty: 'RSA', n: r.n, e: r.e }, format: 'jwk' }));
    } catch {
      // chave ilegível: ignorada
    }
  }
  return out.size ? out : undefined;
}

export class AccessVerifier {
  private keys = new Map<string, KeyObject>();
  private fetchedAt = 0;
  private lastAttempt = 0;
  private inflight: Promise<void> | null = null;
  private readonly now: () => number;
  private readonly fetchCerts: FetchCerts;
  private readonly issuer: string;
  private readonly certsUrl: string;

  constructor(private readonly opts: AccessVerifierOptions) {
    this.now = opts.now ?? Date.now;
    this.fetchCerts = opts.fetchCerts ?? defaultFetchCerts;
    this.issuer = `https://${opts.teamDomain}`;
    this.certsUrl = `${this.issuer}/cdn-cgi/access/certs`;
  }

  /** Busca as chaves (uma busca por vez, no máximo uma por minuto, a menos que `force` e o cache esteja vazio). */
  private refresh(): Promise<void> {
    if (this.inflight) return this.inflight;
    const now = this.now();
    if (now - this.lastAttempt < MIN_FETCH_GAP_MS) return Promise.resolve();
    this.lastAttempt = now;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    this.inflight = this.fetchCerts(this.certsUrl, ctl.signal)
      .then((text) => {
        const parsed = parseJwks(text);
        if (parsed) {
          this.keys = parsed;
          this.fetchedAt = this.now();
        }
      })
      .catch(() => {
        // mantém o cache que houver
      })
      .finally(() => {
        clearTimeout(timer);
        this.inflight = null;
      });
    return this.inflight;
  }

  private async keyFor(kid: string): Promise<KeyObject | undefined> {
    if (!this.keys.size || this.now() - this.fetchedAt > REFRESH_MS || !this.keys.has(kid)) await this.refresh();
    return this.keys.get(kid);
  }

  async verify(token: string | string[] | undefined): Promise<VerifyResult> {
    if (typeof token !== 'string' || !token || token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: 'sem token' };
    const parts = token.split('.');
    if (parts.length !== 3 || !parts.every((p) => B64URL.test(p))) return { ok: false, reason: 'token malformado' };
    const header = decodeJson(parts[0]);
    const payload = decodeJson(parts[1]);
    if (!header || !payload) return { ok: false, reason: 'token malformado' };
    if (header.alg !== 'RS256') return { ok: false, reason: 'algoritmo recusado' };
    if (typeof header.kid !== 'string' || !header.kid) return { ok: false, reason: 'sem kid' };
    const key = await this.keyFor(header.kid);
    if (!key) return { ok: false, reason: 'chave desconhecida ou indisponível' };
    const signed = Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii');
    if (!verify('RSA-SHA256', signed, key, Buffer.from(parts[2], 'base64url'))) return { ok: false, reason: 'assinatura inválida' };
    if (payload.iss !== this.issuer) return { ok: false, reason: 'emissor errado' };
    const aud = payload.aud;
    const auds = typeof aud === 'string' ? [aud] : Array.isArray(aud) ? aud : [];
    if (!auds.includes(this.opts.aud)) return { ok: false, reason: 'aplicação errada' };
    if (payload.type !== undefined && payload.type !== 'app') return { ok: false, reason: 'tipo de token errado' };
    const nowS = this.now() / 1000;
    const exp = payload.exp;
    if (typeof exp !== 'number' || !Number.isFinite(exp) || exp + SKEW_S < nowS) return { ok: false, reason: 'token vencido' };
    const nbf = payload.nbf;
    if (nbf !== undefined && (typeof nbf !== 'number' || nbf - SKEW_S > nowS)) return { ok: false, reason: 'token ainda não vale' };
    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    if (!email || !email.includes('@')) return { ok: false, reason: 'sem email' };
    return { ok: true, identity: { email, exp } };
  }
}
