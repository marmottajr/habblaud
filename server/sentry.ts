// Reporter de erros para o Sentry, sem dependência de runtime (o servidor é
// empacotado com pacotes externos e distribuído sem node_modules de produção).
//
// Privacidade por desenho: só códigos fixos sintetizados saem da máquina.
// A exceção original, mensagens, caminhos, nomes de banca/caso, tokens e
// conteúdo de conversa NUNCA são enviados. Sem HABBLAUD_SENTRY_DSN no
// ambiente o reporter é inerte — nenhuma instalação envia nada por padrão.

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
  const target = parseDsn(env.HABBLAUD_SENTRY_DSN);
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
 * comportamento padrão do Node (encerrar com código 1). Sem DSN, não
 * registra nada e o comportamento fica exatamente como antes.
 */
export function installFatalHandlers(env: NodeJS.ProcessEnv = process.env): boolean {
  if (!parseDsn(env.HABBLAUD_SENTRY_DSN)) return false;
  const fatal = (code: string) => {
    void reportErrorCode(code, { env }).finally(() => process.exit(1));
    setTimeout(() => process.exit(1), 3500).unref();
  };
  process.on('uncaughtException', () => fatal('hub_uncaught_exception'));
  process.on('unhandledRejection', () => fatal('hub_unhandled_rejection'));
  return true;
}
