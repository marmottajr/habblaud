import { describe, expect, it } from 'vitest';
import { projectFolder, recentFolders } from './folders';

describe('pastas sugeridas no Novo agente', () => {
  it('worktree de agente vira o projeto; temporária e relativa ficam de fora', () => {
    expect(projectFolder('/Users/a/Coding/morgana/.claude/worktrees/read-outcome-4c9d08')).toBe('/Users/a/Coding/morgana');
    expect(projectFolder('/Users/a/proj/.codex/worktrees/x/sub')).toBe('/Users/a/proj');
    expect(projectFolder('/Users/a/proj/')).toBe('/Users/a/proj');
    expect(projectFolder('/private/tmp/claude-501/scratch')).toBeUndefined();
    expect(projectFolder('/var/folders/xy/T/abc')).toBeUndefined();
    expect(projectFolder('/Users/a/Library/Application Support/Claude/scratch-workspaces/e8/60/scratch-2026-10-12-315a47')).toBeUndefined();
    expect(projectFolder('relativo')).toBeUndefined();
    expect(projectFolder('C:\\code\\win')).toBe('C:\\code\\win');
    expect(projectFolder('C:\\Users\\DIEGO~1\\AppData\\Local\\Temp\\dbx-claude-code-1')).toBeUndefined();
    expect(projectFolder('C:\\Users\\a\\AppData\\Roaming\\Claude\\scratch-workspaces\\x\\scratch-1')).toBeUndefined();
    expect(projectFolder('C:\\code\\win\\.claude\\worktrees\\feat')).toBe('C:\\code\\win');
    expect(projectFolder(undefined)).toBeUndefined();
  });

  it('junta sessões e salas por pasta, mais recente primeiro, com limite', () => {
    const sessions = [
      { project: '/Users/a/loja', lastAt: 100 },
      { project: '/Users/a/loja/.claude/worktrees/w1', lastAt: 300 },
      { project: '/Users/a/habblaud', lastAt: 200 },
      { project: '/tmp/x', lastAt: 999 },
      { lastAt: 500 },
    ];
    const rooms = [{ path: '/Users/a/sala-nova', lastAt: 250 }, { path: '/Users/a/habblaud', lastAt: 50 }];
    expect(recentFolders(sessions, rooms)).toEqual([
      { path: '/Users/a/loja', name: 'loja', lastAt: 300, sessions: 2 },
      { path: '/Users/a/sala-nova', name: 'sala-nova', lastAt: 250, sessions: 0 },
      { path: '/Users/a/habblaud', name: 'habblaud', lastAt: 200, sessions: 1 },
    ]);
    expect(recentFolders(sessions, rooms, 1).map((f) => f.path)).toEqual(['/Users/a/loja']);
  });

  it('a mesma pasta do Windows (C:\\ ou /mnt/c, qualquer maiúscula) entra uma vez, com o caminho da sessão mais recente', () => {
    const sessions = [
      { project: 'C:\\projetos\\vitrine', lastAt: 100 },
      { project: 'c:\\projetos\\vitrine', lastAt: 300 },
      { project: 'c:\\Users\\a\\projetos\\vitrine', lastAt: 50 },
    ];
    // A sala de uma sessão do Windows vista pelo Habblaud no WSL (sources/watcher.ts traduz o cwd).
    const rooms = [{ path: '/mnt/c/projetos/vitrine', lastAt: 400 }];
    expect(recentFolders(sessions, rooms)).toEqual([
      { path: 'c:\\projetos\\vitrine', name: 'vitrine', lastAt: 400, sessions: 2 },
      { path: 'c:\\Users\\a\\projetos\\vitrine', name: 'vitrine', lastAt: 50, sessions: 1 },
    ]);
  });

  it('sala sem sessão fica com o caminho da sala; fora das unidades do Windows a maiúscula ainda separa', () => {
    expect(recentFolders([], [{ path: '/mnt/d/jogo', lastAt: 1 }]).map((f) => f.path)).toEqual(['/mnt/d/jogo']);
    const posix = [{ project: '/Users/a/Loja', lastAt: 2 }, { project: '/Users/a/loja', lastAt: 1 }];
    expect(recentFolders(posix, []).map((f) => f.path)).toEqual(['/Users/a/Loja', '/Users/a/loja']);
  });
});
