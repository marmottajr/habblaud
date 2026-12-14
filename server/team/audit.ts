// Registro das ações do modo equipe: uma linha JSON por tentativa (aceita ou recusada), sem o texto digitado.
// Um arquivo por mês em <dataDir>/team/, só o dono lê.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export interface AuditEntry {
  id: string;
  email: string;
  role: string;
  kind: string;
  agentId?: string;
  account?: string;
  target?: string;
  result: 'ok' | 'denied' | 'failed';
  status: number;
}

export type Audit = (e: AuditEntry) => void;

export function createAudit(dataDir: string, warn: (msg: string) => void, now: () => number = Date.now): Audit {
  const dir = join(dataDir, 'team');
  return (e) => {
    const at = new Date(now()).toISOString();
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      appendFileSync(join(dir, `actions-${at.slice(0, 7)}.jsonl`), `${JSON.stringify({ at, ...e })}\n`, { mode: 0o600 });
    } catch (err) {
      warn(`audit: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
}
