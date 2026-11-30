// Cliente somente leitura do observability API do Astro AI Office.
// Os DTOs são whitelisted para manter dados internos de execução fora do Habblaud.
export interface AstroOfficeData {
  agents: Array<{
    agent_id: string;
    name: string;
    current_status: string;
    current_tasks: Array<{ task_id: string; title: string; status: string }>;
    last_execution_status: string | null;
    last_execution: string | null;
  }>;
  activity: Array<{
    id: string;
    task_id: string | null;
    agent_id: string;
    status: string;
    started_at: string | null;
    duration_seconds: number | null;
  }>;
  updated_at: string;
}

const text = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const identifier = (v: unknown): string => typeof v === 'string' || typeof v === 'number' ? String(v) : '';
const optionalIdentifier = (v: unknown): string | null => v === null || v === undefined ? null : identifier(v) || null;
const iso = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export class AstroAiOfficeClient {
  private cached: { at: number; data: AstroOfficeData } | undefined;
  private pending: Promise<AstroOfficeData> | undefined;

  constructor(
    private readonly baseUrl: string,
    private readonly fetcher: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async read(): Promise<AstroOfficeData> {
    if (this.cached && this.now() - this.cached.at < 10_000) return this.cached.data;
    if (this.pending) return this.pending;
    this.pending = this.load();
    try {
      const data = await this.pending;
      this.cached = { at: this.now(), data };
      return data;
    } finally {
      this.pending = undefined;
    }
  }

  private async load(): Promise<AstroOfficeData> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    try {
      const get = async (path: string): Promise<any> => {
        const response = await this.fetcher(`${this.baseUrl.replace(/\/+$/, '')}${path}`, { signal: controller.signal });
        if (!response.ok) throw new Error('unavailable');
        return response.json();
      };
      const [agentsPayload, activityPayload] = await Promise.all([
        get('/dashboard/agents'),
        get('/dashboard/activity?limit=20&offset=0'),
      ]);
      const agents = Array.isArray(agentsPayload) ? agentsPayload : agentsPayload.agents;
      const activities = Array.isArray(activityPayload) ? activityPayload : activityPayload.items;
      if (!Array.isArray(agents) || !Array.isArray(activities)) throw new Error('unavailable');
      return {
        agents: agents.map((a: any) => ({
          agent_id: text(a.agent_id), name: text(a.name, text(a.agent_id)),
          current_status: text(a.current_status, 'unknown'),
          current_tasks: (Array.isArray(a.current_tasks) ? a.current_tasks : a.current_task ? [a.current_task] : [])
            .filter((t: any) => t && typeof t === 'object').map((t: any) => ({
              task_id: identifier(t.task_id) || identifier(t.id), title: text(t.title), status: text(t.status),
            })),
          last_execution_status: iso(a.last_execution_status),
          last_execution: iso(a.last_execution?.started_at ?? a.last_execution),
        })).filter((a: any) => a.agent_id),
        activity: activities.map((e: any) => ({
          id: identifier(e.id), task_id: optionalIdentifier(e.task_id), agent_id: text(e.agent_id), status: text(e.status, 'unknown'),
          started_at: iso(e.started_at), duration_seconds: finite(e.duration_seconds),
        })).filter((e: any) => e.id && e.agent_id),
        updated_at: new Date(this.now()).toISOString(),
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
