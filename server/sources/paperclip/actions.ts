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
  /** Tarefa nova para um agente ou, com `user`, para uma pessoa da equipe. */
  createIssue(companyId: string, title: string, description: string, assignee: string, user = false) {
    return this.post(`/companies/${enc(companyId)}/issues`, { title, description, ...(user ? { assigneeUserId: assignee } : { assigneeAgentId: assignee }) });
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

/** Teto do que se baixa de um anexo (o Paperclip aceita 10 MB por padrão). */
const FILE_MAX = 25 * 1024 * 1024;
const FILE_TIMEOUT_MS = 60_000;

export interface PaperclipFiles {
  download(attachmentId: string): Promise<{ status: number; type?: string; bytes?: Buffer }>;
  upload(companyId: string, issueId: string, file: { name: string; type: string; bytes: Buffer }): Promise<{ status: number; id?: string }>;
}

export function createPaperclipFiles(base: string, token: string): PaperclipFiles {
  const request = async <T>(path: string, init: RequestInit, read: (res: Response) => Promise<T>): Promise<T> => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), FILE_TIMEOUT_MS);
    try {
      return await read(await fetch(`${base}/api${path}`, { ...init, headers: { Authorization: `Bearer ${token}` }, signal: ctl.signal, redirect: 'error' }));
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    download: (id) =>
      request(`/attachments/${encodeURIComponent(id)}/content`, {}, async (res) => {
        if (!res.ok || !res.body) return { status: res.status };
        const chunks: Uint8Array[] = [];
        let size = 0;
        for await (const chunk of res.body) {
          size += chunk.length;
          if (size > FILE_MAX) return { status: 413 };
          chunks.push(chunk);
        }
        return { status: res.status, type: res.headers.get('content-type') ?? undefined, bytes: Buffer.concat(chunks) };
      }),
    upload: (companyId, issueId, file) => {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(file.bytes)], { type: file.type }), file.name);
      return request(`/companies/${encodeURIComponent(companyId)}/issues/${encodeURIComponent(issueId)}/attachments`, { method: 'POST', body: form }, async (res) => {
        const data = (await res.json().catch(() => null)) as { id?: unknown } | null;
        return { status: res.status, ...(typeof data?.id === 'string' ? { id: data.id } : {}) };
      });
    },
  };
}
