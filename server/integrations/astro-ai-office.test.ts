import { describe, expect, it, vi } from 'vitest';
import { AstroAiOfficeClient } from './astro-ai-office';

describe('AstroAiOfficeClient', () => {
  it('obtém agentes e atividade, sanitiza os campos e mantém os IDs de tarefa', async () => {
    const fetcher = vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(
      String(url).endsWith('/dashboard/agents')
        ? [
            { agent_id: 'software_engineer', name: 'Software Engineer', current_status: 'executing', current_tasks: [{ id: 7, title: 'API', prompt: 'secret' }], last_execution: { started_at: '2026-11-30T10:00:00Z' }, api_key: 'secret' },
            { agent_id: 'qa_engineer', name: 'QA Engineer', current_status: 'idle', current_tasks: [], last_execution: null },
          ]
        : { items: [{ id: 42, task_id: 7, agent_id: 'software_engineer', status: 'running', started_at: '2026-11-30T10:00:00Z', duration_seconds: 2, input: 'secret', output: 'secret' }] },
    ), { status: 200 }));
    const client = new AstroAiOfficeClient('http://astro.test', fetcher);
    const result = await client.read();
    expect(result.agents[0]).toMatchObject({ agent_id: 'software_engineer', current_status: 'executing', current_tasks: [{ task_id: '7', title: 'API' }] });
    expect(result.agents[1]).toMatchObject({ agent_id: 'qa_engineer', current_status: 'idle', current_tasks: [] });
    expect(result.activity[0]).toMatchObject({ id: '42', task_id: '7', agent_id: 'software_engineer' });
    expect(JSON.stringify(result)).not.toMatch(/secret|input|output|api_key/);
  });

  it('reusa o resultado por 10 segundos', async () => {
    let now = 100;
    const fetcher = vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(String(url).includes('/agents') ? [] : { items: [] }), { status: 200 }));
    const client = new AstroAiOfficeClient('http://astro.test', fetcher, () => now);
    await client.read(); await client.read();
    expect(fetcher).toHaveBeenCalledTimes(2);
    now += 10_001;
    await client.read();
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('falha sem expor detalhes do provedor', async () => {
    const client = new AstroAiOfficeClient('http://astro.test', vi.fn(async () => new Response('private detail', { status: 500 })));
    await expect(client.read()).rejects.toThrow();
  });
});
