// Contas do Gemini CLI: a pasta de dados com e sem GEMINI_CLI_HOME, os aliases e as letras.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseToolAliases } from '../../accounts/detect';
import { tempDir } from '../../test/fixtures';
import { defaultGeminiHome, detectGeminiAccounts, discoverGeminiDirs } from './accounts';

let tmp: ReturnType<typeof tempDir>;
beforeEach(() => { tmp = tempDir(); });
afterEach(() => tmp.cleanup());

function account(...parts: string[]): string {
  const dir = join(tmp.dir, ...parts);
  mkdirSync(join(dir, 'tmp', 'proj', 'chats'), { recursive: true });
  return dir;
}

describe('contas do Gemini CLI', () => {
  it('GEMINI_CLI_HOME troca a pasta pessoal: a conta é a .gemini dentro dela', () => {
    expect(defaultGeminiHome({}, '/home/ana')).toBe(join('/home/ana', '.gemini'));
    expect(defaultGeminiHome({ GEMINI_CLI_HOME: '~/trabalho' }, tmp.dir)).toBe(join(tmp.dir, 'trabalho', '.gemini'));

    const own = account('.gemini');
    const work = account('trabalho', '.gemini');
    expect(discoverGeminiDirs({ GEMINI_CLI_HOME: join(tmp.dir, 'trabalho') }, tmp.dir)).toEqual([work, own]);
  });

  it('acha ~/.gemini-x e ~/.gemini-x/.gemini; HABBLAUD_GEMINI_DIRS continua sendo a própria pasta', () => {
    const own = account('.gemini');
    const flat = account('.gemini-b');
    const nested = account('.gemini-c', '.gemini');
    expect(discoverGeminiDirs({}, tmp.dir)).toEqual([own, flat, nested]);
    expect(discoverGeminiDirs({ HABBLAUD_GEMINI_DIRS: flat }, tmp.dir)).toEqual([flat]);
  });

  it('alias com GEMINI_CLI_HOME dá o atalho à conta certa, e cada conta tem a sua letra', () => {
    expect(parseToolAliases("alias gt='GEMINI_CLI_HOME=~/trabalho gemini'", '/home/ana', 'gemini')).toEqual([
      { name: 'gt', configDir: join('/home/ana', 'trabalho', '.gemini') },
    ]);
    const own = account('.gemini');
    const work = account('trabalho', '.gemini');
    const env = { GEMINI_CLI_HOME: join(tmp.dir, 'trabalho') };
    expect(detectGeminiAccounts([work, own], { home: tmp.dir, env }).map((a) => a.short)).toEqual(['T', 'G']);
    writeFileSync(join(tmp.dir, '.bashrc'), "alias gt='GEMINI_CLI_HOME=~/trabalho gemini'\n");
    expect(detectGeminiAccounts([own, work], { home: tmp.dir, env: {} }).map((a) => a.short)).toEqual(['G', 'GT']);
  });
});
