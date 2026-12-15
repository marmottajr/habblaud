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
  /** O código escrito no texto que foi para o Paperclip. */
  code?: string;
  /** Decisão tomada numa aprovação. */
  choice?: string;
  result: 'attempt' | 'ok' | 'denied' | 'failed';
  status: number;
}

/** false = não gravou (disco cheio, permissão). */
export type Audit = (e: AuditEntry) => boolean;

export function createAudit(dataDir: string, warn: (msg: string) => void, now: () => number = Date.now): Audit {
  const dir = join(dataDir, 'team');
  return (e) => {
    const at = new Date(now()).toISOString();
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      appendFileSync(join(dir, `actions-${at.slice(0, 7)}.jsonl`), `${JSON.stringify({ at, ...e })}\n`, { mode: 0o600 });
      return true;
    } catch (err) {
      warn(`audit: ${err instanceof Error ? err.message : String(err)}`);
      return false;
    }
  };
}
