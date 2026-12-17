import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { ContextWindowReader, parseContextFile, plausibleWindow, safeSessionId } from './context-window';

describe('janela de contexto gravada pelo tap', () => {
  let tmp: ReturnType<typeof tempDir>;
  let now: number;
  let reader: ContextWindowReader;
  const write = (id: string, body: unknown) => {
    mkdirSync(join(tmp.dir, 'context'), { recursive: true });
    writeFileSync(join(tmp.dir, 'context', `${id}.json`), typeof body === 'string' ? body : JSON.stringify(body));
  };

  beforeEach(() => {
    tmp = tempDir();
    now = 1_000_000;
    reader = new ContextWindowReader(tmp.dir, () => now);
  });
  afterEach(() => tmp.cleanup());

  it('lê a janela da sessão; sem arquivo, desconhecida', () => {
    expect(reader.get('sess-1')).toBeUndefined();
    write('sess-1', { sessionId: 'sess-1', contextWindow: 1_000_000, fetchedAt: 1 });
    now += 5_000;
    expect(reader.get('sess-1')).toBe(1_000_000);
  });

  it('relê no máximo a cada 5 s e só quando o arquivo mudou', () => {
    write('s', { sessionId: 's', contextWindow: 200_000 });
    expect(reader.get('s')).toBe(200_000);
    write('s', { sessionId: 's', contextWindow: 1_000_000, x: 'tamanho diferente' });
    now += 1_000;
    expect(reader.get('s')).toBe(200_000);
    now += 5_000;
    expect(reader.get('s')).toBe(1_000_000);
  });

  it('arquivo de outra sessão, janela implausível, JSON quebrado ou id perigoso: desconhecida', () => {
    write('a', { sessionId: 'b', contextWindow: 200_000 });
    write('c', { sessionId: 'c', contextWindow: 12 });
    write('d', '{"sessionId": "d", "contextW');
    expect(reader.get('a')).toBeUndefined();
    expect(reader.get('c')).toBeUndefined();
    expect(reader.get('d')).toBeUndefined();
    expect(reader.get('../a')).toBeUndefined();
  });

  it('auxiliares', () => {
    expect(safeSessionId('9f1c-ab_2')).toBe('9f1c-ab_2');
    for (const bad of ['', 'a/b', 'a.b', '..', 42, undefined, 'x'.repeat(129)]) expect(safeSessionId(bad)).toBeUndefined();
    expect(plausibleWindow(200_000)).toBe(200_000);
    expect(plausibleWindow('1000000')).toBe(1_000_000);
    for (const bad of [999, 1.5e8, 2.5, -1, null, 'abc', '']) expect(plausibleWindow(bad)).toBeUndefined();
    expect(parseContextFile('[]', 'x')).toBeUndefined();
    expect(parseContextFile('{"sessionId":"x","contextWindow":200000}', 'x')).toBe(200_000);
  });
});
