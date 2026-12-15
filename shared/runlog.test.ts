import { describe, expect, it } from 'vitest';
import { mergeRunEvents, readRunLog, RUN_EVENTS_MAX } from './runlog';

const line = (chunk: unknown, stream = 'stdout') => JSON.stringify({ ts: 't', stream, chunk: typeof chunk === 'string' ? chunk : JSON.stringify(chunk) });

describe('registro da execução', () => {
  it('junta o texto, mostra ferramenta sem a saída e para na linha pela metade', () => {
    const content = [
      line('[paperclip] Usando a pasta padrão'),
      line({ type: 'acpx.session', agent: 'claude' }),
      line({ type: 'acpx.text_delta', text: 'Vou ' }),
      line({ type: 'acpx.text_delta', text: 'ler.' }),
      line({ type: 'acpx.tool_call', tag: 'tool_call', toolCallId: 't1', name: 'Read File', status: 'pending', text: 'Read File (pending)' }),
      line({ type: 'acpx.tool_call', tag: 'tool_call_update', toolCallId: 't1', name: 'Read /pasta/a.md', status: null, text: 'Read /pasta' }),
      line({ type: 'acpx.tool_call', tag: 'tool_call_update', toolCallId: 't1', name: 'Read File', status: 'completed', text: 'conteúdo secreto do arquivo' }),
      line({ type: 'acpx.status', tag: 'usage_update', text: 'usage' }),
      line('saída do comando com segredo', 'stderr'),
      line({ type: 'acpx.result', summary: 'Pronto.' }),
      'não é json',
      '{"stream":"stdout","chunk":"pela me',
    ].join('\n');
    const r = readRunLog(content);
    expect(r.events).toEqual([
      { kind: 'note', text: 'Usando a pasta padrão' },
      { kind: 'text', text: 'Vou ler.' },
      { kind: 'tool', id: 't1', name: 'Read /pasta/a.md', status: 'done' },
      { kind: 'result', text: 'Pronto.' },
    ]);
    expect(JSON.stringify(r.events)).not.toContain('secreto');
    expect(JSON.stringify(r.events)).not.toContain('segredo');
    expect(r.consumed).toBe(new TextEncoder().encode(content.slice(0, content.lastIndexOf('\n') + 1)).length);
  });

  it('segura o texto do fim enquanto roda, para mascarar um segredo partido', () => {
    const content = [line({ type: 'acpx.text_delta', text: 'chave Bearer abcdef' }), line({ type: 'acpx.text_delta', text: '1234567890secretXYZ' })].join('\n') + '\n';
    expect(readRunLog(content)).toEqual({ events: [], consumed: 0 });
    const done = readRunLog(content, { final: true });
    expect(JSON.stringify(done.events)).not.toMatch(/abcdef|secretXYZ/);
    expect(done.consumed).toBe(new TextEncoder().encode(content).length);
    const then = readRunLog(content + line({ type: 'acpx.tool_call', tag: 'tool_call', toolCallId: 't', name: 'Bash' }) + '\n');
    expect(JSON.stringify(then.events)).not.toMatch(/abcdef|secretXYZ/);
    expect(then.events.at(-1)).toMatchObject({ kind: 'tool' });
  });

  it('mascara o segredo partido em pedaços e no limite do bloco; solta o texto parado', () => {
    const at = (ts: string, text: string) => JSON.stringify({ ts, stream: 'stdout', chunk: JSON.stringify({ type: 'acpx.text_delta', text }) });
    const split = [at('2026-01-02T03:00:00.000Z', `${'a'.repeat(3990)} Bearer abcdef`), at('2026-01-02T03:00:00.100Z', '123456789secretXYZ fim')].join('\n') + '\n';
    const r = readRunLog(split, { final: true });
    expect(JSON.stringify(r.events)).not.toMatch(/abcdef|secretXYZ/);
    expect(r.events.length).toBe(2);
    const now = Date.parse('2026-01-02T03:00:00.100Z');
    // Recente: espera; parado há mais de 10 s: vai.
    expect(readRunLog(split.slice(split.indexOf('\n') + 1), { now }).events).toEqual([]);
    expect(readRunLog(split.slice(split.indexOf('\n') + 1), { now: now + 11_000 }).events).toEqual([{ kind: 'text', text: '123456789secretXYZ fim' }]);
  });

  it('atualização de ferramenta e stderr não quebram a máscara nem prendem o texto; emoji não é partido', () => {
    const at = (ts: string, chunk: unknown, stream = 'stdout') => JSON.stringify({ ts, stream, chunk: JSON.stringify(chunk) });
    const t0 = '2026-01-02T03:00:00.000Z';
    const tool = (status?: string) => ({ type: 'acpx.tool_call', tag: status ? 'tool_call_update' : 'tool_call', toolCallId: 'k', name: 'Bash', ...(status ? { status } : {}) });
    const log = [at(t0, tool()), at(t0, { type: 'acpx.text_delta', text: 'Bearer abcdef' }), at(t0, tool('completed')), at(t0, { type: 'acpx.text_delta', text: '123456789secretXYZ' })].join('\n') + '\n';
    const r = readRunLog(log, { final: true });
    expect(JSON.stringify(r.events)).not.toMatch(/abcdef|secretXYZ/);
    expect(r.events.map((e) => e.kind)).toEqual(['tool', 'text']);
    // stderr depois do texto não renova o prazo de 10 s.
    const late = [at(t0, { type: 'acpx.text_delta', text: 'oi' }), at('2026-01-02T03:00:30.000Z', 'x', 'stderr')].join('\n') + '\n';
    expect(readRunLog(late, { now: Date.parse('2026-01-02T03:00:30.000Z') }).events).toEqual([{ kind: 'text', text: 'oi' }]);
    const emoji = readRunLog(`${at(t0, { type: 'acpx.text_delta', text: `${'a'.repeat(3999)}😀b` })}\n`, { final: true });
    expect(emoji.events.map((e) => (e.kind === 'text' ? e.text.length : 0))).toEqual([3999, 3]);
  });

  it('continua entre pedidos e guarda só o final', () => {
    const list = mergeRunEvents([], [{ kind: 'tool', id: 'x', name: 'Bash', status: 'running' }, { kind: 'text', text: 'a' }]);
    mergeRunEvents(list, [{ kind: 'text', text: 'b' }, { kind: 'tool', id: 'x', status: 'failed' }, { kind: 'tool', id: 'x', status: 'running' }]);
    expect(list).toEqual([{ kind: 'tool', id: 'x', name: 'Bash', status: 'failed' }, { kind: 'text', text: 'ab' }]);
    // Um só pedaço com segredo também é mascarado, e texto longo continua num bloco novo.
    const one = readRunLog(`${line({ type: 'acpx.text_delta', text: 'token Bearer abcdef1234567890xyz' })}\n`, { final: true });
    expect(JSON.stringify(one.events)).not.toContain('abcdef1234567890');
    const long = mergeRunEvents([], [{ kind: 'text', text: 'a'.repeat(3990) }, { kind: 'text', text: 'b'.repeat(20) }]);
    expect(long.map((e) => (e.kind === 'text' ? e.text.length : 0))).toEqual([3990, 20]);
    const many = mergeRunEvents([], Array.from({ length: RUN_EVENTS_MAX + 10 }, (_, i) => ({ kind: 'note' as const, text: String(i) })));
    expect(many).toHaveLength(RUN_EVENTS_MAX);
    expect(many[0]).toEqual({ kind: 'note', text: '10' });
  });
});
