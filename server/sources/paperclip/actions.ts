// Ações do escritório sobre o Paperclip (modo equipe): lista fixa de chamadas, com a chave de ações (separada da de
// leitura). Nada de proxy genérico: o caminho é sempre montado aqui, com os ids que a fonte leu do Paperclip.
const TIMEOUT_MS = 8_000;

export type PaperclipPost = (path: string, body: unknown) => Promise<{ status: number; data: unknown }>;

export function createPaperclipPost(base: string, token: string): PaperclipPost {
  return async (path, body) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${base}/api${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
        signal: ctl.signal,
        redirect: 'error',
      });
      const text = (await res.text()).slice(0, 64 * 1024);
      let data: unknown;
      try {
        data = text ? (JSON.parse(text) as unknown) : undefined;
      } catch {
        data = undefined;
      }
      return { status: res.status, data };
    } finally {
      clearTimeout(timer);
    }
  };
}

export type Decision = 'approve' | 'reject' | 'request-revision';

const enc = encodeURIComponent;

export class PaperclipActions {
  constructor(private readonly post: PaperclipPost) {}

  decide(approvalId: string, decision: Decision, decisionNote: string | undefined) {
    return this.post(`/approvals/${enc(approvalId)}/${decision}`, decisionNote ? { decisionNote } : {});
  }
  comment(issueId: string, body: string, clientRequestId: string) {
    return this.post(`/issues/${enc(issueId)}/comments`, { body, clientRequestId });
  }
  // Comentar numa issue e criar uma já atribuída acordam o responsável no próprio Paperclip: nada de wakeup à parte.
  createIssue(companyId: string, title: string, description: string, assigneeAgentId: string) {
    return this.post(`/companies/${enc(companyId)}/issues`, { title, description, assigneeAgentId });
  }
  pause(agentId: string) {
    return this.post(`/agents/${enc(agentId)}/pause`, {});
  }
  resume(agentId: string) {
    return this.post(`/agents/${enc(agentId)}/resume`, {});
  }
  cancelRun(runId: string) {
    return this.post(`/heartbeat-runs/${enc(runId)}/cancel`, {});
  }
}
