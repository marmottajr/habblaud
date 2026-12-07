import { describe, expect, it } from 'vitest';
import {
  cleanPromptForTitle,
  createGeminiState,
  decodeAntigravityArgs,
  describeGeminiTool,
  fileUriToPath,
  inferWorkspacePath,
  normalizeGeminiWorkspace,
  parseGeminiJsonSession,
  parseGeminiLine,
} from './session';

describe('parser de sessões do Google Antigravity e Gemini CLI', () => {
  it('interpreta transcript.jsonl do Google Antigravity (prompt, tokens+cache, ferramentas, tasks, ask_question, resposta)', () => {
    const state = createGeminiState();
    const ctx = { idPrefix: '.gemini:s1', now: 1_000 };

    const r1 = parseGeminiLine(
      state,
      JSON.stringify({
        step_index: 0,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: '2026-12-04T12:00:00Z',
        content: 'Corrija o parser usando token=ghp_1234567890abcdef1234567890abcdef',
      }),
      ctx,
    );
    expect(r1.signals).toEqual([{ type: 'turnStart' }]);
    expect(state.turnOpen).toBe(true);
    expect(state.title).toContain('Corrija o parser');
    expect(state.title).not.toContain('ghp_1234567890abcdef');

    const r2 = parseGeminiLine(
      state,
      JSON.stringify({
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-04T12:00:05Z',
        model: 'gemini-4-hydrogen-high',
        input_tokens: 4_000,
        cache_read_tokens: 36_000,
        output_tokens: 500,
        tool_calls: [
          { name: 'read_file', args: { Path: '/workspace/app/src/index.ts' } },
          {
            name: 'update_steps',
            args: {
              steps: [
                { title: 'Ler código', status: 'done' },
                { title: 'Editar parser', status: 'in_progress' },
              ],
            },
          },
          { name: 'invoke_subagent', args: { Role: 'Code Researcher', Prompt: 'Check tests' } },
        ],
      }),
      ctx,
    );
    expect(state.model).toBe('gemini-4-hydrogen-high');
    // input_tokens + cache_read_tokens
    expect(state.stats.tokensIn).toBe(40_000);
    expect(state.stats.tokensOut).toBe(500);
    expect(state.stats.toolCalls).toBe(3);
    expect(state.stats.subagents).toBe(1);
    expect(state.tasks).toEqual([
      { id: '1', title: 'Ler código', status: 'completed' },
      { id: '2', title: 'Editar parser', status: 'in_progress' },
    ]);
    expect(r2.activities.map((a) => a.activity.kind)).toEqual(['read', 'plan', 'delegate']);
    expect(state.seenPaths).toContain('/workspace/app/src/index.ts');

    // ask_question gera sinal 'waiting'
    const r3 = parseGeminiLine(
      state,
      JSON.stringify({
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-04T12:00:10Z',
        tool_calls: [{ name: 'ask_question', args: { questions: [{ question: 'Qual porta?', options: ['4747'] }] } }],
      }),
      ctx,
    );
    expect(r3.signals.some((s) => s.type === 'waiting')).toBe(true);

    // Resposta final encerra turno
    const r4 = parseGeminiLine(
      state,
      JSON.stringify({
        step_index: 3,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: '2026-12-04T12:00:15Z',
        content: 'Tudo corrigido!',
      }),
      ctx,
    );
    expect(state.turnOpen).toBe(false);
    expect(r4.signals).toEqual([{ type: 'turnEnd' }]);
    expect(r4.activities[0]?.activity.kind).toBe('respond');
  });

  it('interpreta session-*.jsonl moderno do Gemini CLI', () => {
    const state = createGeminiState();
    const ctx = { idPrefix: '.gemini:cli1', now: 2_000 };

    const metaRes = parseGeminiLine(
      state,
      JSON.stringify({
        sessionId: 'cli-session-1',
        projectHash: 'deadbeef',
        startTime: '2026-12-04T10:00:00Z',
        lastUpdated: '2026-12-04T10:00:00Z',
        kind: 'main',
      }),
      ctx,
    );
    expect(metaRes.signals[0]).toMatchObject({ type: 'meta', meta: { sessionId: 'cli-session-1', format: 'gemini-cli' } });

    parseGeminiLine(
      state,
      JSON.stringify({
        type: 'user',
        id: 'u1',
        timestamp: '2026-12-04T10:00:02Z',
        content: 'Rode os testes do projeto',
      }),
      ctx,
    );
    expect(state.title).toBe('Rode os testes do projeto');
    expect(state.turnOpen).toBe(true);

    const g1 = parseGeminiLine(
      state,
      JSON.stringify({
        type: 'gemini',
        id: 'g1',
        timestamp: '2026-12-04T10:00:05Z',
        model: 'gemini-2.5-pro',
        content: '',
        toolCalls: [{ id: 'tc1', name: 'run_shell_command', args: { command: 'npm test' }, status: 'executing' }],
        tokens: { input: 1_200, output: 150, cached: 400 },
      }),
      ctx,
    );
    expect(state.model).toBe('gemini-2.5-pro');
    expect(state.stats.tokensIn).toBe(1_200);
    expect(state.stats.tokensOut).toBe(150);
    expect(state.stats.toolCalls).toBe(1);
    expect(g1.activities[0]?.activity.kind).toBe('test');
    expect(g1.signals).toContainEqual({ type: 'turnStart' });

    const g2 = parseGeminiLine(
      state,
      JSON.stringify({
        type: 'gemini',
        id: 'g2',
        timestamp: '2026-12-04T10:00:12Z',
        model: 'gemini-2.5-pro',
        content: 'Todos os 10 testes passaram.',
        tokens: { input: 500, output: 80 },
      }),
      ctx,
    );
    expect(state.turnOpen).toBe(false);
    expect(g2.signals).toContainEqual({ type: 'turnEnd' });

    parseGeminiLine(state, JSON.stringify({ $set: { lastUpdated: '2026-12-04T10:01:00Z' } }), ctx);
    expect(state.lastAt).toBe(Date.parse('2026-12-04T10:01:00Z'));
  });

  it('interpreta session-*.json legado (monolítico) do Gemini CLI', () => {
    const state = createGeminiState();
    const raw = JSON.stringify({
      sessionId: 'legacy-1',
      projectHash: 'cafe1234',
      startTime: '2026-12-04T09:00:00Z',
      lastUpdated: '2026-12-04T09:01:00Z',
      messages: [
        { type: 'user', id: 'm1', timestamp: '2026-12-04T09:00:01Z', content: 'Edite o README' },
        {
          type: 'gemini',
          id: 'm2',
          timestamp: '2026-12-04T09:00:30Z',
          model: 'gemini-2.5-flash',
          content: 'Pronto!',
          toolCalls: [{ id: 'c1', name: 'replace', args: { file_path: '/repo/README.md' }, status: 'success' }],
          tokens: { input: 800, output: 120 },
        },
      ],
    });
    const res = parseGeminiJsonSession(state, raw, { idPrefix: '.gemini:legacy-1', now: 3_000 });
    expect(state.title).toBe('Edite o README');
    expect(state.model).toBe('gemini-2.5-flash');
    expect(state.stats.toolCalls).toBe(1);
    expect(state.stats.tokensIn).toBe(800);
    expect(state.stats.tokensOut).toBe(120);
    expect(state.turnOpen).toBe(false);
    expect(res.activities.some((a) => a.activity.kind === 'edit')).toBe(true);
  });

  it('describeGeminiTool e inferWorkspacePath tratam ferramentas MCP, browser, worktrees T3 e args JSON do Antigravity', () => {
    expect(describeGeminiTool('call_mcp_tool', { ServerName: 'github', ToolName: 'list_prs', Arguments: {} }).desc.kind).toBe('mcp');
    expect(describeGeminiTool('browser_navigate', { url: 'http://localhost:3000' }).desc.kind).toBe('browser');
    expect(describeGeminiTool('edit_file', { Path: '/Users/dev/proj/src/a.ts' }).desc.kind).toBe('edit');
    expect(inferWorkspacePath(['/Users/dev/proj/src/a.ts', '/Users/dev/proj/test/b.ts'])).toBe('/Users/dev/proj');

    // Worktree do T3 Code conta como o projeto pai (via projectRoots ou <base>/<projeto>)
    const projectRoots = new Map<string, string>([
      ['habblaud', 'C:\\Users\\ExampleUser\\habblaud'],
      ['demoproject', 'C:\\www\\DemoProject'],
    ]);
    expect(
      inferWorkspacePath(
        [
          'C:\\Users\\ExampleUser\\.t3\\worktrees\\habblaud\\agente-gemini-support-abc\\server\\index.ts',
          'C:\\Users\\ExampleUser\\.t3\\worktrees\\habblaud\\agente-gemini-support-abc\\package.json',
        ],
        projectRoots,
      ),
    ).toBe('C:\\Users\\ExampleUser\\habblaud');
    expect(
      normalizeGeminiWorkspace('C:\\Users\\ExampleUser\\.t3\\worktrees\\DemoProject\\fix-mp-123\\src\\a.ts', projectRoots),
    ).toBe('C:\\www\\DemoProject');
    expect(fileUriToPath('file:///c%3A/www/DemoProject')).toBe('C:\\www\\DemoProject');
    expect(normalizeGeminiWorkspace('file:///c%3A/www/DemoProject', projectRoots)).toBe('C:\\www\\DemoProject');

    // Args JSON-codificados do Antigravity transcript.jsonl
    const decoded = decodeAntigravityArgs({
      Path: '"C:\\\\Users\\\\ExampleUser\\\\habblaud\\\\scripts\\\\docker-up.ts"',
      steps: '[{"title":"Passo 1","status":"in_progress"}]',
      StartLine: '1',
    });
    expect(decoded.Path).toBe('C:\\Users\\ExampleUser\\habblaud\\scripts\\docker-up.ts');
    expect(Array.isArray(decoded.steps)).toBe(true);
    expect(decoded.StartLine).toBe(1);

    // Limpeza de títulos injetados pelo T3 Code (fechados, truncados, banners [T3 Code: ...] e prefixo de sub-agent)
    expect(cleanPromptForTitle('<t3_code_instructions>\n## T3 Code\nregras...\n</t3_code_instructions>\n<user_request>\n[T3 Code: this message came through T3]\n\nCorrija o bug do filtro\n</user_request>')).toBe('Corrija o bug do filtro');
    expect(cleanPromptForTitle('<t3_code_instructions>\n## T3 Code\ninstrucoes truncadas sem fechar...')).toBe('');
    expect(cleanPromptForTitle('[T3 Code: the agent in T3 thread "Habblaud: integrar Gemini" delegated this]\n\nVerifique /api/health')).toBe('Verifique /api/health');
    expect(cleanPromptForTitle('[T3 Code: the agent in T3 thread "Habblaud: integrar Gemini" sent a message...')).toBe('Habblaud: integrar Gemini');
    expect(cleanPromptForTitle('[T3 Code: the agent in T3 thread "Fix [bug] in parser" sent this message]\n\nValide os testes')).toBe('Valide os testes');
    expect(cleanPromptForTitle('Act as the review sub-agent for this task.\n\nSOMENTE LEITURA. Revise server/sources/gemini/*.')).toBe('SOMENTE LEITURA. Revise server/sources/gemini/*.');
    expect(
      cleanPromptForTitle(
        '<USER_REQUEST>\nAct as the research sub-agent for this task.\n\nInvestigue os metadados de sessão\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n2026-12-04\n</ADDITIONAL_METADATA>',
      ),
    ).toBe('Investigue os metadados de sessão');
    expect(cleanPromptForTitle('Act as the review sub-agent for this task.')).toBe('');

    // Ignora caminhos internos .gemini e .t3/userdata
    expect(inferWorkspacePath(['/Users/dev/.gemini/antigravity/brain/x/plan.md'])).toBeUndefined();
    expect(inferWorkspacePath(['C:\\Users\\ExampleUser\\.t3\\userdata\\providers\\antigravity\\abc\\antigravity-acp\\brain\\x\\a.md'])).toBeUndefined();
  });
});
