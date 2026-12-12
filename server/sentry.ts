// Reporter de erros para o Sentry, sem dependência de runtime (o servidor é
// empacotado com pacotes externos e distribuído sem node_modules de produção).
//
// Privacidade por desenho: só códigos fixos sintetizados saem da máquina.
// A exceção original, mensagens, caminhos, nomes de banca/caso, tokens e
// conteúdo de conversa NUNCA são enviados. O DSN padrão da distribuição vai
// embutido (chave pública de ingestão, decisão do Bruno em 2026-12-12);
// HABBLAUD_SENTRY_DSN sobrescreve, e vazio/"off" desliga o reporter.

const DEFAULT_DSN =
  'https://2974ec63bb96d2f4f259cb96f187a038@o4512557746094080.ingest.us.sentry.io/4512557752451072';

/**
 * Resolve o DSN efetivo: ambiente ausente usa o padrão embutido; ambiente
 * vazio ou "off"/"0"/"false" desliga; qualquer outro valor sobrescreve.
 */
export function resolveDsn(env: NodeJS.ProcessEnv): string | undefined {
  const fromEnv = env.HABBLAUD_SENTRY_DSN;
  if (fromEnv === undefined) return DEFAULT_DSN;
  const normalized = fromEnv.trim().toLowerCase();
  if (normalized === '' || normalized === 'off' || normalized === '0' || normalized === 'false') {
    return undefined;
  }
  return fromEnv;
}

export interface SentryTarget {
  envelopeUrl: string;
  publicKey: string;
}

/** Interpreta um DSN do Sentry; devolve undefined para qualquer formato inválido. */
export function parseDsn(dsn: string | undefined): SentryTarget | undefined {
  if (!dsn) return undefined;
  try {
    const url = new URL(dsn.trim());
    const projectId = url.pathname.replace(/^\/+/, '');
    if (!url.username || !/^\d+$/.test(projectId)) return undefined;
    return {
      envelopeUrl: `${url.protocol}//${url.host}/api/${projectId}/envelope/`,
      publicKey: url.username,
    };
  } catch {
    return undefined;
  }
}

const THROTTLE_MS = 10 * 60 * 1000;
const lastSent = new Map<string, number>();

export interface ReportOptions {
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  now?: () => number;
}

/**
 * Envia um evento sintetizado com o código fixo informado. Nunca lança:
 * falha do reporter não pode derrubar nem atrasar o aplicativo.
 */
export async function reportErrorCode(code: string, options: ReportOptions = {}): Promise<boolean> {
  const env = options.env ?? process.env;
  const target = parseDsn(resolveDsn(env));
  if (!target) return false;
  const now = (options.now ?? Date.now)();
  const previous = lastSent.get(code);
  if (previous !== undefined && now - previous < THROTTLE_MS) return false;
  lastSent.set(code, now);

  const eventId = globalThis.crypto.randomUUID().replace(/-/g, '');
  const event = {
    event_id: eventId,
    timestamp: new Date(now).toISOString(),
    platform: 'node',
    level: 'error',
    environment: 'production',
    exception: { values: [{ type: 'DisseroHubError', value: code }] },
    tags: { code },
  };
  const envelope = [
    JSON.stringify({ event_id: eventId, sent_at: new Date(now).toISOString() }),
    JSON.stringify({ type: 'event' }),
    JSON.stringify(event),
  ].join('\n');

  try {
    const fetchFn = options.fetchFn ?? fetch;
    const response = await fetchFn(target.envelopeUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-sentry-envelope',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_key=${target.publicKey}, sentry_client=disserohub-reporter/1.0`,
      },
      body: envelope,
      signal: AbortSignal.timeout(3000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Registra os erros fatais do processo com código fixo e preserva o
 * comportamento padrão do Node (encerrar com código 1). Com o reporter
 * desligado (HABBLAUD_SENTRY_DSN vazio/"off"), não registra nada e o
 * comportamento fica exatamente como antes.
 */
export function installFatalHandlers(env: NodeJS.ProcessEnv = process.env): boolean {
  if (!parseDsn(resolveDsn(env))) return false;
  const fatal = (code: string) => {
    void reportErrorCode(code, { env }).finally(() => process.exit(1));
    setTimeout(() => process.exit(1), 3500).unref();
  };
  process.on('uncaughtException', () => fatal('hub_uncaught_exception'));
  process.on('unhandledRejection', () => fatal('hub_unhandled_rejection'));
  return true;
}
