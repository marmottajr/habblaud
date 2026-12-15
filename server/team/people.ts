// Pessoas da equipe no escritório (specs/006-pessoas-no-escritorio): quem tem chave do Paperclip ligada na ACL e está
// com o escritório aberto vira boneco. Quem é cada uma vem da própria chave (`/cli-auth/me`), relida a cada 10 min ou
// quando a chave muda.
import type { PaperclipCall } from '../sources/paperclip/actions';
import type { PaperclipPerson } from '../sources/paperclip/source';
import { allows, type AccountSet } from './acl';

const IDENTITY_MS = 10 * 60_000;

export interface PeopleDeps {
  acl: { people(): { email: string; keyFile: string; sector?: string }[]; accountsOf(email: string): AccountSet | undefined };
  /** A chamada com a chave do arquivo e a impressão dela; undefined = arquivo ilegível ou vazio. */
  paperclip(keyFile: string): { call: PaperclipCall; key: string } | undefined;
  /** Está com o escritório aberto agora (TeamHttp.online)? */
  online(email: string): boolean;
  now?: () => number;
}

interface Identity {
  key: string;
  at: number;
  userId: string;
  name: string;
  companyIds: string[];
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export class TeamPeople {
  private readonly cache = new Map<string, Identity>();
  private readonly now: () => number;

  constructor(private readonly deps: PeopleDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** As pessoas online agora, cada uma uma vez (a mesma conta do Paperclip em dois emails conta uma). */
  async list(): Promise<PaperclipPerson[]> {
    const out = new Map<string, PaperclipPerson>();
    for (const p of this.deps.acl.people()) {
      if (!this.deps.online(p.email)) continue;
      const id = await this.identity(p.email, p.keyFile);
      const set = this.deps.acl.accountsOf(p.email);
      if (id && set && !out.has(id.userId)) out.set(id.userId, { userId: id.userId, name: id.name, companyIds: id.companyIds, allows: (account) => allows(set, account), ...(p.sector ? { sector: p.sector } : {}) });
    }
    return [...out.values()];
  }

  /**
   * Todas as pessoas com chave ligada, online ou não (visão Equipe, specs/007), cada conta uma vez, na ordem da ACL.
   * `failed`: quantas têm chave legível mas não deu para saber quem são agora (a lista da equipe sai incompleta).
   */
  async everyone(): Promise<{ list: { userId: string; name: string }[]; failed: number }> {
    const out = new Map<string, { userId: string; name: string }>();
    let failed = 0;
    for (const p of this.deps.acl.people()) {
      const id = await this.identity(p.email, p.keyFile);
      if (!id && this.deps.paperclip(p.keyFile)) failed++;
      if (id && !out.has(id.userId)) out.set(id.userId, { userId: id.userId, name: id.name });
    }
    return { list: [...out.values()], failed };
  }

  private async identity(email: string, keyFile: string): Promise<Identity | undefined> {
    const client = this.deps.paperclip(keyFile);
    if (!client) return undefined;
    const hit = this.cache.get(email);
    if (hit && hit.key === client.key && this.now() - hit.at < IDENTITY_MS) return hit;
    try {
      const r = await client.call('GET', '/cli-auth/me');
      if (r.status !== 200) return undefined;
      const user = rec(rec(r.data).user);
      const userId = str(user.id);
      if (!userId) return undefined;
      const companies = rec(r.data).companyIds;
      const id: Identity = {
        key: client.key,
        at: this.now(),
        userId,
        name: str(user.name) ?? email.split('@')[0],
        companyIds: Array.isArray(companies) ? companies.filter((c): c is string => typeof c === 'string') : [],
      };
      this.cache.set(email, id);
      return id;
    } catch {
      return undefined;
    }
  }
}
