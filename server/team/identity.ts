// Nome e cargo reais dos agentes do OpenBot no modo equipe.
//
// Cada agente do OpenBot trabalha numa pasta própria (o `cwd` da sessão, ".../Agents/agent-<uuid>"), e a primeira
// linha do AGENTS.md dela segue "# <Nome> — <cargo>". O Syncthing traz esses AGENTS.md para HABBLAUD_TEAM_OPENBOT_AGENTS
// (<pasta>/agent-<uuid>/AGENTS.md). O texto é só exibição: a conta que decide quem vê o agente vem da pasta de
// sessões sincronizada, nunca daqui. Linha fora do formato = sem identidade (fica o sorteio do upstream).
import { readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { AgentIdentity } from '../model/office';

const NAME_MAX = 40;
const ROLE_MAX = 60;
const DIR_RE = /^agent-[0-9a-f-]{8,64}$/i;
const CHECK_MS = 60_000;

function clean(s: string, max: number): string {
  return s.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max).trim();
}

/** "# Nome — cargo" (travessão, meia-risca ou hífen cercado de espaços); undefined fora do formato. */
export function parseAgentsHeading(firstLine: string): AgentIdentity | undefined {
  const m = /^#\s+(.+?)\s+[—–-]\s+(.+)$/.exec(firstLine.trim());
  if (!m) return undefined;
  const name = clean(m[1], NAME_MAX);
  const role = clean(m[2], ROLE_MAX);
  return name ? { name, ...(role ? { role } : {}) } : undefined;
}

interface Entry {
  stamp: string;
  checkedAt: number;
  ident?: AgentIdentity;
}

export class OpenBotIdentity {
  private cache = new Map<string, Entry>();

  constructor(
    private readonly agentsDir: string,
    private readonly now: () => number = Date.now,
  ) {}

  resolve(cwd: string): AgentIdentity | undefined {
    const dir = basename(cwd.replace(/[\\/]+$/, ''));
    if (!DIR_RE.test(dir)) return undefined;
    const file = join(this.agentsDir, dir, 'AGENTS.md');
    const t = this.now();
    const hit = this.cache.get(dir);
    if (hit && t - hit.checkedAt < CHECK_MS) return hit.ident;
    let stamp = 'ausente';
    try {
      const st = statSync(file);
      stamp = `${st.mtimeMs}:${st.size}`;
    } catch {
      // sem arquivo: sem identidade
    }
    if (hit && hit.stamp === stamp) {
      hit.checkedAt = t;
      return hit.ident;
    }
    let ident: AgentIdentity | undefined;
    if (stamp !== 'ausente') {
      try {
        const head = readFileSync(file, 'utf8').slice(0, 512).split('\n', 1)[0];
        ident = parseAgentsHeading(head);
      } catch {
        ident = undefined;
      }
    }
    this.cache.set(dir, { stamp, checkedAt: t, ident });
    return ident;
  }
}
