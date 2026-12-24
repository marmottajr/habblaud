// Formato legado (`session-*.json`, um documento regravado inteiro): o leitor, o terminal, as Entregas e o feed. E o que
// vale para os dois formatos: estado do turno, pasta com ponto no nome e o histórico.
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TerminalEntry } from '../../../shared/types';
import { AccountsService } from '../../accounts/service';
import { DeliveryIndex } from '../../deliveries/deliveries';
import { NameStore } from '../../model/names';
import { Office } from '../../model/office';
import { tempDir } from '../../test/fixtures';
import { openTranscript } from '../terminal';
import { GeminiHistory } from './history';
import { GeminiJsonTail } from './json-tail';
import { createGeminiState, inferWorkspacePath, normalizeGeminiDir, parseGeminiLine } from './session';
import { GeminiSource } from './source';
import { createGeminiTerminalParser } from './terminal';

type Msg = Record<string, unknown>;

let tmp: ReturnType<typeof tempDir>;
let home: string;
let clock: number;
beforeEach(() => {
  tmp = tempDir();
  home = join(tmp.dir, '.gemini');
  clock = Date.now() - 60_000;
});
afterEach(() => tmp.cleanup());

const at = (ms: number) => new Date(ms).toISOString();
const user = (id: string, content: string, t = clock): Msg => ({ type: 'user', id, timestamp: at(t), content });
const tool = (id: string, status: string, extra: Msg = {}): Msg => ({
  type: 'gemini', id, timestamp: at(clock), toolCalls: [{ id: `${id}-t`, name: 'run_shell_command', status, args: { command: `npm run ${id}` } }], ...extra,
});
const answer = (id: string, content: string): Msg => ({ type: 'gemini', id, timestamp: at(clock), content });

const chat = (name: string, hash = 'proj') => join(home, 'tmp', hash, 'chats', name);

/** Grava o documento como o Gemini CLI: indentado e sem quebra de linha no fim. Cada gravação avança o relógio. */
function save(file: string, messages: Msg[], sessionId = 'leg-1'): void {
  mkdirSync(dirname(file), { recursive: true });
  clock += 1_000;
  writeFileSync(file, JSON.stringify({ sessionId, projectHash: 'proj', startTime: at(clock), lastUpdated: at(clock), messages }, null, 2));
  utimesSync(file, new Date(clock), new Date(clock));
}

function officeWith(): { office: Office; source: GeminiSource } {
  const accounts = new AccountsService({ dirs: [], home: tmp.dir, env: {}, onChange: () => {}, now: () => clock });
  const office: Office = new Office({
    names: new NameStore(null), version: '1.0.0', startedAt: clock,
    accounts: (s) => accounts.list(s), sources: () => source.sources(),
    accountName: (id) => accounts.find(id)?.detected.name, now: () => clock,
  });
  const source: GeminiSource = new GeminiSource({ accounts, office, dirs: [home], home: tmp.dir, now: () => clock });
  return { office, source };
}

/** O feed ao vivo, pelos ids. */
const feedOf = (office: Office) => (office as unknown as { feed: Array<{ id: string }> }).feed.map((f) => f.id);

const ids = (lines: string[]) => lines.map((l) => (JSON.parse(l) as Msg).id ?? 'head');

describe('GeminiJsonTail', () => {
  it('entrega tudo na primeira leitura e depois só a partir da primeira mensagem alterada', () => {
    const file = chat('session-a.json');
    save(file, [user('u1', 'Oi'), tool('g1', 'executing')]);
    const tail = new GeminiJsonTail(file);
    expect(ids(tail.read().lines)).toEqual(['head', 'u1', 'g1']);
    expect(tail.read()).toEqual({ lines: [], reset: false, missing: false, more: false });

    save(file, [user('u1', 'Oi', clock - 1_000), tool('g1', 'success')]);
    save(file, [user('u1', 'Oi', clock - 2_000), tool('g1', 'success'), answer('g2', 'Pronto')]);
    const next = tail.read();
    expect(next.reset).toBe(false);
    expect(ids(next.lines)).toEqual(['head', 'g1', 'g2']);
  });

  it('conversa rebobinada recomeça; arquivo pego no meio da gravação espera a próxima', () => {
    const file = chat('session-a.json');
    save(file, [user('u1', 'Oi'), answer('g1', 'Olá'), user('u2', 'E aí')]);
    const tail = new GeminiJsonTail(file);
    tail.read();
    writeFileSync(file, '{"sessionId":"leg-1","messages":[{"type":"us');
    expect(tail.read()).toMatchObject({ lines: [], reset: false });
    save(file, [user('u1', 'Oi')]);
    const again = tail.read();
    expect(again.reset).toBe(true);
    expect(ids(again.lines)).toEqual(['head', 'u1']);
    rmSync(file);
    expect(tail.read().missing).toBe(true);
  });

  it('mensagem sem id nem horário fica com a posição e o horário da anterior', () => {
    const file = chat('session-a.json');
    save(file, [user('u1', 'Oi'), { type: 'gemini', content: 'Olá' }]);
    const [, first, second] = new GeminiJsonTail(file).read().lines.map((l) => JSON.parse(l) as Msg);
    expect(second).toMatchObject({ id: '#1', timestamp: first.timestamp });
  });
});

describe('terminal e Entregas com o .json legado', () => {
  function entriesOf(file: string): TerminalEntry[] {
    const parser = createGeminiTerminalParser();
    const tail = openTranscript(parser, file);
    tail.seekTail(4 * 1024 * 1024);
    return tail.read().lines.flatMap((l) => parser.push(l));
  }

  it('mostra a conversa de um arquivo indentado, sem quebra de linha no fim', () => {
    const file = chat('session-a.json');
    save(file, [user('u1', 'Pergunta'), answer('g1', 'Resposta')]);
    expect(entriesOf(file).map((e) => [e.kind, e.id])).toEqual([['user', 'u1:u'], ['assistant', 'g1:a']]);
  });

  it('conversa acima da janela: só o fim dela, e o que chegar depois', () => {
    const file = chat('session-a.json');
    const messages = Array.from({ length: 100 }, (_, i) => answer(`g${i}`, `${i} ${'oi '.repeat(300)}`));
    save(file, messages);
    const tail = new GeminiJsonTail(file);
    expect(tail.seekTail(20_000)).toBeGreaterThan(0);
    const got = ids(tail.read().lines);
    expect(got.length).toBeGreaterThan(10);
    expect(got.length).toBeLessThan(25);
    expect([got[0], got.at(-1)]).toEqual(['head', 'g99']);
    save(file, [...messages, answer('g100', 'Fim')]);
    expect(ids(tail.read().lines)).toEqual(['head', 'g100']);
  });

  it('cada pedido do documento vira uma entrega', async () => {
    const file = chat('session-a.json');
    const long = 'Corrigi o problema do login e rodei os testes do projeto.';
    save(file, [user('u1', 'Conserte'), tool('g1', 'success'), answer('g2', long), user('u2', 'E o outro?'), tool('g3', 'success'), answer('g4', long)]);
    const index = new DeliveryIndex({
      sessions: async () => [{ account: '.gemini', provider: 'gemini', sessionId: 'leg-1', projectDir: 'x', lastAt: clock, size: 1, open: false }],
      resolve: () => ({ path: file, createParser: createGeminiTerminalParser }),
      isBusy: () => false,
    });
    expect(await index.list()).toHaveLength(2);
  });
});

describe('GeminiSource com o .json legado', () => {
  it('regravar o arquivo não repete atividades no feed, mesmo depois de rebobinar a conversa', () => {
    mkdirSync(join(home, 'tmp', 'proj'), { recursive: true });
    writeFileSync(join(home, 'tmp', 'proj', '.project_root'), '/w/app');
    const file = chat('session-a.json');
    const { office, source } = officeWith();
    // Mais que as 30 atividades recentes que o escritório deduplica sozinho.
    const messages = [user('u1', 'Rode tudo'), ...Array.from({ length: 50 }, (_, i) => tool(`g${i}`, 'success'))];
    save(file, messages);
    source.poll();
    const feed = () => feedOf(office);
    expect(feed()).toHaveLength(51);

    save(file, [...messages, tool('g50', 'executing')]);
    source.poll();
    expect(feed()).toHaveLength(52);
    expect(office.commit().snapshot.agents[0]).toMatchObject({ status: 'working', stats: { toolCalls: 51 } });

    save(file, messages.slice(0, 40));
    source.poll();
    const after = feed();
    expect(after).toHaveLength(52);
    expect(new Set(after).size).toBe(52);
  });

  it('sessão antiga retomada: só o que é de agora vai para o feed', () => {
    mkdirSync(join(home, 'tmp', 'proj'), { recursive: true });
    writeFileSync(join(home, 'tmp', 'proj', '.project_root'), '/w/app');
    const file = chat('session-a.json');
    const { office, source } = officeWith();
    const old = user('u1', 'Pedido de ontem', clock - 86_400_000);
    save(file, [old, user('u2', 'Pedido de agora')]);
    source.poll();
    expect(feedOf(office)).toEqual([expect.stringContaining('#u2')]);
  });
});

describe('estado do turno', () => {
  const step = (state: ReturnType<typeof createGeminiState>, m: Msg) => parseGeminiLine(state, JSON.stringify(m), { idPrefix: 'g', now: clock });

  it('texto junto com ferramentas não encerra o turno; a resposta sem ferramentas, sim', () => {
    const state = createGeminiState();
    step(state, user('u1', 'Rode os testes'));
    const both = step(state, tool('g1', 'success', { content: 'Vou rodar os testes.' }));
    expect(state.turnOpen).toBe(true);
    expect(both.signals).toEqual([{ type: 'progress' }]);
    expect(both.activities.map((a) => a.activity.kind).at(-1)).not.toBe('respond');
    expect(both.activities).toHaveLength(2);
    step(state, answer('g2', 'Passou tudo.'));
    expect(state.turnOpen).toBe(false);
  });

  it('pensamentos e ferramentas concluídas reabrem o turno', () => {
    const state = createGeminiState();
    step(state, answer('g1', 'Vou olhar.'));
    expect(state.turnOpen).toBe(false);
    step(state, tool('g1', 'success', { content: 'Vou olhar.' }));
    expect(state.turnOpen).toBe(true);
    step(state, answer('g2', 'Hm.'));
    step(state, { type: 'gemini', id: 'g3', timestamp: at(clock), thoughts: [{ subject: 'Plano' }] });
    expect(state.turnOpen).toBe(true);
  });

  it('todas as ferramentas canceladas encerram o turno', () => {
    const state = createGeminiState();
    step(state, user('u1', 'Apague'));
    step(state, tool('g1', 'cancelled'));
    expect(state.turnOpen).toBe(false);
  });
});

describe('pasta com ponto no nome', () => {
  it('cwd e .project_root valem como vieram', () => {
    expect(normalizeGeminiDir('/home/u/meusite.com')).toBe('/home/u/meusite.com');
    expect(normalizeGeminiDir('/home/u/next.js/')).toBe('/home/u/next.js');
    expect(normalizeGeminiDir('/home/u/.gemini/tmp')).toBeUndefined();

    mkdirSync(join(home, 'tmp', 'proj'), { recursive: true });
    writeFileSync(join(home, 'tmp', 'proj', '.project_root'), '/home/u/meusite.com\n');
    save(chat('session-a.json'), [user('u1', 'Oi')]);
    const { office, source } = officeWith();
    source.poll();
    expect(office.commit().snapshot.rooms[0]?.path).toBe('/home/u/meusite.com');
  });

  it('argumento de pasta de uma ferramenta também; o de arquivo continua valendo a pasta dele', () => {
    const paths = (name: string, args: Msg) => {
      const state = createGeminiState();
      parseGeminiLine(state, JSON.stringify({ type: 'gemini', id: 'g', toolCalls: [{ id: 't', name, status: 'success', args }] }), { idPrefix: 'g', now: clock });
      return inferWorkspacePath(state.seenPaths);
    };
    expect(paths('run_shell_command', { command: 'ls', dir_path: '/home/u/next.js' })).toBe('/home/u/next.js');
    expect(paths('list_directory', { path: '/home/u/next.js' })).toBe('/home/u/next.js');
    expect(paths('read_file', { file_path: '/home/u/next.js/index.ts' })).toBe('/home/u/next.js');
  });
});

describe('GeminiHistory', () => {
  it('corta pela data antes de ler os cabeçalhos e só relê o que mudou', async () => {
    for (let i = 0; i < 6; i++) save(chat(`session-${i}.json`), [user('u1', `Pedido ${i}`)], `leg-${i}`);
    const history = new GeminiHistory({ accounts: () => [{ id: '.gemini', dir: home }], openAgentOf: () => undefined, now: () => clock, limit: 3 });
    expect((await history.list()).map((s) => s.title)).toEqual(['Pedido 5', 'Pedido 4', 'Pedido 3']);
    expect(history.reads).toBe(3);
    await history.list();
    expect(history.reads).toBe(3);
    save(chat('session-0.json'), [user('u1', 'Pedido 0 de novo')], 'leg-0');
    expect((await history.list()).map((s) => s.title)).toEqual(['Pedido 0 de novo', 'Pedido 5', 'Pedido 4']);
    expect(history.reads).toBe(4);
  });
});
