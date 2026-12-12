import { describe, expect, it, vi } from 'vitest';
import { installFatalHandlers, parseDsn, reportErrorCode, resolveDsn } from './sentry';

const DSN = 'https://chavepublica@o0.ingest.example.invalid/123456';

describe('reporter do Sentry', () => {
  it('interpreta DSN válido e recusa formato inválido', () => {
    expect(parseDsn(DSN)).toEqual({
      envelopeUrl: 'https://o0.ingest.example.invalid/api/123456/envelope/',
      publicKey: 'chavepublica',
    });
    expect(parseDsn(undefined)).toBeUndefined();
    expect(parseDsn('nao-e-url')).toBeUndefined();
    expect(parseDsn('https://host/sem-projeto')).toBeUndefined();
  });

  it('desligado por ambiente é inerte: nada é enviado', async () => {
    const fetchFn = vi.fn(async () => new Response('{}', { status: 200 }));
    for (const off of ['', 'off', '0', 'false']) {
      await expect(
        reportErrorCode('hub_teste_inerte', { env: { HABBLAUD_SENTRY_DSN: off }, fetchFn }),
      ).resolves.toBe(false);
      expect(installFatalHandlers({ HABBLAUD_SENTRY_DSN: off })).toBe(false);
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('sem ambiente usa o DSN padrão embutido; ambiente sobrescreve', async () => {
    expect(parseDsn(resolveDsn({}))?.envelopeUrl).toContain('/api/4512557752451072/envelope/');
    expect(resolveDsn({ HABBLAUD_SENTRY_DSN: DSN })).toBe(DSN);
    const calls: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      calls.push(url);
      return new Response('{}', { status: 200 });
    });
    await expect(
      reportErrorCode('hub_teste_padrao', { env: {}, fetchFn: fetchFn as unknown as typeof fetch }),
    ).resolves.toBe(true);
    expect(calls[0]).toContain('/api/4512557752451072/envelope/');
  });

  it('envia só o código fixo, sem nenhum dado da máquina', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('{}', { status: 200 });
    });
    const ok = await reportErrorCode('hub_teste_envio', {
      env: { HABBLAUD_SENTRY_DSN: DSN },
      fetchFn: fetchFn as unknown as typeof fetch,
      now: () => 1_700_000_000_000,
    });
    expect(ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://o0.ingest.example.invalid/api/123456/envelope/');
    const body = String(calls[0].init.body);
    expect(body).toContain('hub_teste_envio');
    // Nenhum campo de identidade, caminho ou conteúdo pode acompanhar o evento.
    for (const forbidden of ['server_name', 'user', 'request', 'breadcrumbs', 'stacktrace', 'C:\\', '/home/']) {
      expect(body).not.toContain(forbidden);
    }
    const event = JSON.parse(body.split('\n')[2]) as Record<string, unknown>;
    expect(Object.keys(event).sort()).toEqual(
      ['environment', 'event_id', 'exception', 'level', 'platform', 'tags', 'timestamp'].sort(),
    );
  });

  it('limita repetição do mesmo código e nunca lança em falha de rede', async () => {
    const fetchFn = vi.fn(async () => { throw new Error('rede fora'); });
    const options = {
      env: { HABBLAUD_SENTRY_DSN: DSN },
      fetchFn: fetchFn as unknown as typeof fetch,
      now: () => 1_700_000_100_000,
    };
    await expect(reportErrorCode('hub_teste_throttle', options)).resolves.toBe(false);
    await expect(reportErrorCode('hub_teste_throttle', options)).resolves.toBe(false);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});
