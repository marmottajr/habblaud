// Setores do escritório do Paperclip: um arquivo JSON (fora do repo) diz em que sala de trabalho cada agente fica.
//   { "default": "Geral", "sectors": { "Marketing": ["Marina", "Bia"], "Vendas": ["Henrique"] } }
// O Paperclip não tem "setor" no cadastro, então a ligação é pelo nome do agente. Quem não está no arquivo vai para a sala
// `default` (padrão: nenhuma divisão, tudo na sala da empresa, como antes).
export interface Sectors {
  /** nome do agente em minúsculas -> setor */
  byAgent: Map<string, string>;
  fallback?: string;
}

const NAME_MAX = 40;
const SECTORS_MAX = 20;

/** Arquivo malformado devolve undefined (a fonte mantém o último bom). */
export function parseSectors(raw: string): Sectors | undefined {
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return undefined;
  const { sectors, default: fallback } = j as { sectors?: unknown; default?: unknown };
  if (!sectors || typeof sectors !== 'object' || Array.isArray(sectors)) return undefined;
  const entries = Object.entries(sectors as Record<string, unknown>);
  if (entries.length > SECTORS_MAX) return undefined;
  const byAgent = new Map<string, string>();
  for (const [name, agents] of entries) {
    if (!name.trim() || name.length > NAME_MAX || !Array.isArray(agents)) return undefined;
    for (const a of agents) {
      if (typeof a !== 'string' || !a.trim()) return undefined;
      const key = a.trim().toLowerCase();
      // Mesmo nome em dois setores é erro de quem escreveu: a lista toda é recusada.
      if (byAgent.has(key)) return undefined;
      byAgent.set(key, name.trim());
    }
  }
  if (fallback !== undefined && (typeof fallback !== 'string' || !fallback.trim() || fallback.length > NAME_MAX)) return undefined;
  const fb = typeof fallback === 'string' ? fallback.trim() : undefined;
  return { byAgent, ...(fb ? { fallback: fb } : {}) };
}

/** Setor do agente; undefined = sem divisão (sala da empresa). */
export function sectorOf(sectors: Sectors | undefined, agentName: string): string | undefined {
  return sectors ? (sectors.byAgent.get(agentName.trim().toLowerCase()) ?? sectors.fallback) : undefined;
}

/** Parte do caminho virtual da sala: só letras e números, com um prefixo do nome para não colidir. */
export function sectorSlug(name: string): string {
  const base = name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) >>> 0;
  return `${base || 's'}-${h.toString(36)}`;
}
