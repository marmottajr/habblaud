// Salas por canal do OpenBot (https://openbot.run). O OpenBot roda cada agente na pasta própria
// (~/OpenBot/Agents/<id>), então cada agente virava uma sala com o id dele. Aqui o Habblaud lê, somente leitura, os
// canais e agentes do banco do OpenBot e leva cada agente para a sala do canal em que trabalha: a pasta anexada ao
// canal (a mesma sala do Claude Code/Codex aberto no repositório) e o nome do canal.
//
// Regras: o agente vai para o canal que lidera; sem liderar, para o único canal de que é membro; membro de vários
// canais sem liderar nenhum fica na própria sala. Canal sem pasta usa a pasta do líder como sala. Canais arquivados
// não contam. A sala segue o agente, não cada conversa.
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathKey } from './room-aliases';

export interface OpenBotAgent {
  id: string;
  workspacePath: string;
}

export interface OpenBotChannel {
  id: string;
  name: string;
  archived: boolean;
  leadAgentId?: string;
  memberIds: string[];
  folders: string[];
}

export interface OpenBotRoom {
  /** Pasta da sala (sem normalizar). */
  path: string;
  /** Nome do canal. */
  name: string;
}

export interface OpenBotRoomMap {
  /** pathKey(pasta do agente) → sala do canal. */
  redirects: Map<string, OpenBotRoom>;
  /** pathKey(pasta da sala) → nome do canal. */
  names: Map<string, string>;
}

export function buildOpenBotRoomMap(agents: readonly OpenBotAgent[], channels: readonly OpenBotChannel[]): OpenBotRoomMap {
  const workspace = new Map(agents.map((a) => [a.id, a.workspacePath]));
  const active = channels.filter((c) => !c.archived && c.name.trim()).sort((a, b) => a.name.localeCompare(b.name));
  const roomOf = new Map<string, OpenBotRoom>();
  const names = new Map<string, string>();
  for (const c of active) {
    const owner = [c.leadAgentId, ...c.memberIds].find((id) => id && workspace.has(id));
    const path = c.folders.find((f) => f.trim()) ?? (owner ? workspace.get(owner) : undefined);
    if (!path) continue;
    const room = { path, name: c.name.trim() };
    roomOf.set(c.id, room);
    if (!names.has(pathKey(path))) names.set(pathKey(path), room.name);
  }
  const redirects = new Map<string, OpenBotRoom>();
  for (const a of agents) {
    const leads = active.filter((c) => c.leadAgentId === a.id && roomOf.has(c.id));
    const member = active.filter((c) => c.memberIds.includes(a.id) && roomOf.has(c.id));
    const chosen = leads[0] ?? (member.length === 1 ? member[0] : undefined);
    if (chosen) redirects.set(pathKey(a.workspacePath), roomOf.get(chosen.id)!);
  }
  return { redirects, names };
}

interface SqliteDb {
  prepare(sql: string): { all(): unknown[] };
  close(): void;
}

function openReadOnly(file: string): SqliteDb {
  // node:sqlite existe sem flag a partir do Node 22.13; carregado só quando há banco do OpenBot.
  const sqlite = process.getBuiltinModule?.('node:sqlite') as
    | { DatabaseSync: new (path: string, opts: { readOnly: boolean }) => SqliteDb }
    | undefined;
  if (!sqlite) throw new Error('node:sqlite indisponível');
  return new sqlite.DatabaseSync(file, { readOnly: true });
}

function parse(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== 'string') return undefined;
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

/** Agentes e canais das projeções do banco do OpenBot. Linhas que não se leem são puladas. */
export function readOpenBotDb(file: string): { agents: OpenBotAgent[]; channels: OpenBotChannel[] } {
  const db = openReadOnly(file);
  try {
    const agents: OpenBotAgent[] = [];
    for (const row of db.prepare('SELECT agent_json FROM projection_agents').all() as { agent_json: unknown }[]) {
      const j = parse(row.agent_json);
      const id = str(j?.id);
      const workspacePath = str(j?.workspacePath);
      if (id && workspacePath) agents.push({ id, workspacePath });
    }
    const channels: OpenBotChannel[] = [];
    for (const row of db.prepare('SELECT channel_json FROM projection_channels').all() as { channel_json: unknown }[]) {
      const j = parse(row.channel_json);
      const id = str(j?.id);
      if (!j || !id) continue;
      const members = Array.isArray(j.members) ? j.members : [];
      const folders = Array.isArray(j.folders) ? j.folders : [];
      channels.push({
        id,
        name: str(j.name) ?? '',
        archived: j.archived === true,
        ...(str(j.leadAgentId) ? { leadAgentId: str(j.leadAgentId) } : {}),
        memberIds: members.map((m) => str((m as { agentId?: unknown } | null)?.agentId)).filter((x): x is string => !!x),
        folders: folders.filter((f): f is string => typeof f === 'string'),
      });
    }
    return { agents, channels };
  } finally {
    db.close();
  }
}

/** Pasta padrão do banco do OpenBot em cada sistema. */
export function defaultOpenBotDb(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  const home = env.HOME || homedir();
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'OpenBot', 'openbot.db');
  if (platform === 'win32') return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'OpenBot', 'openbot.db');
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'OpenBot', 'openbot.db');
}

function dbMtime(file: string): number | undefined {
  let latest: number | undefined;
  for (const f of [file, `${file}-wal`]) {
    try {
      latest = Math.max(latest ?? 0, statSync(f).mtimeMs);
    } catch {
      /* sem arquivo */
    }
  }
  return latest;
}

export interface OpenBotRoomsOptions {
  dbPath: string;
  read?: (file: string) => { agents: OpenBotAgent[]; channels: OpenBotChannel[] };
  mtime?: (file: string) => number | undefined;
  onError?: (err: unknown) => void;
}

export class OpenBotRooms {
  private map: OpenBotRoomMap = { redirects: new Map(), names: new Map() };
  private seen: number | undefined;

  constructor(private readonly opts: OpenBotRoomsOptions) {}

  /** Relê o banco quando ele mudou. Devolve true quando o mapa pode ter mudado. */
  refresh(): boolean {
    const m = (this.opts.mtime ?? dbMtime)(this.opts.dbPath);
    if (m === undefined) {
      const had = this.map.redirects.size > 0 || this.map.names.size > 0;
      this.map = { redirects: new Map(), names: new Map() };
      this.seen = undefined;
      return had;
    }
    if (m === this.seen) return false;
    this.seen = m;
    try {
      const { agents, channels } = (this.opts.read ?? readOpenBotDb)(this.opts.dbPath);
      this.map = buildOpenBotRoomMap(agents, channels);
    } catch (err) {
      this.map = { redirects: new Map(), names: new Map() };
      this.opts.onError?.(err);
    }
    return true;
  }

  /** Pasta da sala do canal para a pasta de trabalho de uma sessão, se ela é de um agente do OpenBot. */
  redirect(cwd: string): string | undefined {
    const key = pathKey(cwd);
    for (const [ws, room] of this.map.redirects) if (key === ws || key.startsWith(`${ws}/`)) return room.path;
    return undefined;
  }

  /** Nome do canal para a sala desta pasta. */
  roomName(path: string): string | undefined {
    return this.map.names.get(pathKey(path));
  }
}
