// Permissões do modo equipe: um JSON fora do repositório (HABBLAUD_TEAM_ACL) que liga cada email às contas que ele
// vê. Formato: {"users": {"pessoa@example.com": {"accounts": "*" | ["paperclip-exp", ".claude-openbot"]}}}.
//
// Falha fecha: arquivo ausente, ilegível ou fora do formato = ninguém vê nada (e um aviso no log). O arquivo é relido
// quando muda (mtime, tamanho ou inode), no máximo uma conferência por segundo.
import { resolve } from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import { tr } from '../../shared/i18n';

export type AccountSet = '*' | ReadonlySet<string>;

/** O que dá para fazer numa conta: só ver; responder e mandar mensagem; ou também pausar e cancelar. */
export type Role = 'viewer' | 'operator' | 'admin';
const ROLES: readonly string[] = ['viewer', 'operator', 'admin'];

export interface Acl {
  users: ReadonlyMap<string, AccountSet>;
  /** email -> conta (ou "*") -> papel; só existe no formato {"accounts": {"conta": "papel"}}. */
  roles: ReadonlyMap<string, ReadonlyMap<string, Role>>;
  /** email -> arquivo com a chave do Paperclip dessa pessoa ("paperclipKey"); sem ele, ela não age. */
  keys: ReadonlyMap<string, string>;
  /** email -> nomes dos agentes (minúsculos) em que o papel vale ("agents"); fora deles, só vê. */
  agents: ReadonlyMap<string, ReadonlySet<string>>;
  /** email -> setor ("sector"): a sala em que o boneco da pessoa fica. */
  sectors: ReadonlyMap<string, string>;
}

const EMPTY: Acl = { users: new Map(), roles: new Map(), keys: new Map(), agents: new Map(), sectors: new Map() };

/** Valida o conteúdo do arquivo; undefined = formato inválido (nada vale). */
export function parseAcl(text: string): Acl | undefined {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return undefined;
  }
  const users = (j as Record<string, unknown> | null)?.users;
  if (!users || typeof users !== 'object' || Array.isArray(users)) return undefined;
  const out = new Map<string, AccountSet>();
  const roles = new Map<string, Map<string, Role>>();
  const keys = new Map<string, string>();
  const agents = new Map<string, Set<string>>();
  const sectors = new Map<string, string>();
  for (const [rawEmail, rule] of Object.entries(users)) {
    const email = rawEmail.trim().toLowerCase();
    // Repetido (só muda a caixa): os papéis de uma entrada sobrariam na outra. Arquivo inválido.
    if (!email.includes('@') || out.has(email)) return undefined;
    const keyFile = (rule as Record<string, unknown> | null)?.paperclipKey;
    if (keyFile !== undefined) {
      if (typeof keyFile !== 'string' || !keyFile.startsWith('/')) return undefined;
      // Um arquivo por pessoa: repetido, as duas sairiam no Paperclip com o nome de uma só.
      const file = resolve(keyFile);
      if ([...keys.values()].includes(file)) return undefined;
      keys.set(email, file);
    }
    const names = (rule as Record<string, unknown> | null)?.agents;
    if (names !== undefined) {
      if (!Array.isArray(names) || !names.length || !names.every((n) => typeof n === 'string' && n.trim())) return undefined;
      agents.set(email, new Set(names.map((n: string) => n.trim().toLowerCase())));
    }
    const sector = (rule as Record<string, unknown> | null)?.sector;
    if (sector !== undefined) {
      if (typeof sector !== 'string' || !sector.trim()) return undefined;
      sectors.set(email, sector.trim());
    }
    const accounts = (rule as Record<string, unknown> | null)?.accounts;
    if (accounts === '*') out.set(email, '*');
    else if (Array.isArray(accounts) && accounts.every((a) => typeof a === 'string' && a.trim())) out.set(email, new Set(accounts.map((a: string) => a.trim())));
    else if (accounts && typeof accounts === 'object' && !Array.isArray(accounts)) {
      const byAccount = new Map<string, Role>();
      for (const [account, role] of Object.entries(accounts)) {
        if (!account.trim() || typeof role !== 'string' || !ROLES.includes(role)) return undefined;
        byAccount.set(account.trim(), role as Role);
      }
      roles.set(email, byAccount);
      out.set(email, byAccount.has('*') ? '*' : new Set(byAccount.keys()));
    } else return undefined;
  }
  return { users: out, roles, keys, agents, sectors };
}

/**
 * Papel do email na conta, para um agente: com a lista "agents", o papel só vale nos agentes dela (por nome; nome
 * desconhecido = só vê). `null` = a ação não mexe em agente nenhum (tarefa só da pessoa): vale o papel da conta. ponytail: por nome, dois agentes de contas diferentes com o mesmo nome contam juntos.
 */
export function roleIn(acl: Acl, email: string, account: string | undefined, agent: string | null | undefined): Role {
  const key = email.trim().toLowerCase();
  const byAccount = acl.roles.get(key);
  const role = (account && byAccount?.get(account)) || byAccount?.get('*') || 'viewer';
  const only = acl.agents.get(key);
  return only && agent !== null && !(agent && only.has(agent.trim().toLowerCase())) ? 'viewer' : role;
}

/** Vê o item deste agente? Com a lista "agents", só os agentes dela (sem agente ou nome desconhecido = não); sem a lista, todos. */
export function seesAgent(acl: Acl, email: string, agent: string | undefined): boolean {
  const only = acl.agents.get(email.trim().toLowerCase());
  return !only || (!!agent && only.has(agent.trim().toLowerCase()));
}

/** Uma conta está liberada no conjunto? */
export function allows(set: AccountSet, account: string | undefined): boolean {
  if (!account) return false;
  return set === '*' || set.has(account);
}

export class AclFile {
  private acl: Acl = EMPTY;
  private stamp = '';
  private checkedAt = 0;
  private listeners = new Set<() => void>();

  constructor(
    private readonly file: string,
    private readonly warn: (msg: string) => void,
    private readonly now: () => number = Date.now,
  ) {}

  /** Avisado quando o conteúdo efetivo muda (as transmissões abertas reavaliam o acesso). */
  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  }

  private reload(): void {
    const t = this.now();
    if (t - this.checkedAt < 1_000) return;
    this.checkedAt = t;
    let stamp: string;
    try {
      const st = statSync(this.file);
      stamp = `${st.mtimeMs}:${st.ctimeMs}:${st.size}:${st.ino}:${st.mode}`;
    } catch {
      stamp = 'ausente';
    }
    if (stamp === this.stamp) return;
    this.stamp = stamp;
    let next: Acl = EMPTY;
    if (stamp === 'ausente') this.warn(tr('ACL do modo equipe ausente: ninguém tem acesso.'));
    else {
      let parsed: Acl | undefined;
      try {
        parsed = parseAcl(readFileSync(this.file, 'utf8'));
      } catch {
        parsed = undefined;
      }
      if (parsed) next = parsed;
      else this.warn(tr('ACL do modo equipe inválida: ninguém tem acesso até corrigir o arquivo.'));
    }
    this.acl = next;
    for (const cb of this.listeners) cb();
  }

  /** Contas liberadas para o email; undefined = sem regra (sem acesso). */
  roleOf(email: string, account: string | undefined, agent: string | null | undefined): Role {
    this.reload();
    return roleIn(this.acl, email, account, agent);
  }

  /** Administra alguma conta? (independe de quais contas a fonte já leu): mostra a aba Equipe (specs/007). */
  isAdmin(email: string): boolean {
    this.reload();
    return [...(this.acl.roles.get(email.toLowerCase())?.values() ?? [])].includes('admin');
  }

  /** Opera ou administra alguma conta? (independe de quais contas a fonte já leu) */
  canOperate(email: string): boolean {
    this.reload();
    return [...(this.acl.roles.get(email.toLowerCase())?.values() ?? [])].some((r) => r !== 'viewer');
  }

  /** Quem tem chave ligada (vira boneco no escritório), com o setor de cada um. */
  people(): { email: string; keyFile: string; sector?: string }[] {
    this.reload();
    return [...this.acl.keys].map(([email, keyFile]) => {
      const sector = this.acl.sectors.get(email);
      return { email, keyFile, ...(sector ? { sector } : {}) };
    });
  }

  /** Recentes e Agenda: com a lista "agents", só o que é dos agentes dela. */
  seesAgent(email: string, agent: string | undefined): boolean {
    this.reload();
    return seesAgent(this.acl, email, agent);
  }

  keyFile(email: string): string | undefined {
    this.reload();
    return this.acl.keys.get(email.trim().toLowerCase());
  }

  accountsOf(email: string): AccountSet | undefined {
    this.reload();
    return this.acl.users.get(email.trim().toLowerCase());
  }
}
