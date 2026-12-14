// Ações do escritório sobre o Paperclip (modo equipe): lista fixa de chamadas, com a chave de ações (separada da de
// leitura). Nada de proxy genérico: o caminho é sempre montado aqui, com os ids que a fonte leu do Paperclip.
const TIMEOUT_MS = 8_000;

export type PaperclipPost = (path: string, body: unknown) => Promise<{ status: number; data: unknown }>;
export type PaperclipCall = (method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => Promise<{ status: number; data: unknown }>;

/** Resposta maior que isto é cortada (vira dado ausente, não metade de um JSON). */
const RESPONSE_MAX = 2 * 1024 * 1024;

export function createPaperclipCall(base: string, token: string): PaperclipCall {
  return async (method, path, body) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${base}/api${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
        ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
        signal: ctl.signal,
        redirect: 'error',
      });
      const text = await res.text();
      let data: unknown;
      try {
        data = text && text.length <= RESPONSE_MAX ? (JSON.parse(text) as unknown) : undefined;
      } catch {
        data = undefined;
      }
      return { status: res.status, data };
    } finally {
      clearTimeout(timer);
    }
  };
}

export function createPaperclipPost(base: string, token: string): PaperclipPost {
  const call = createPaperclipCall(base, token);
  return (path, body) => call('POST', path, body);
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
