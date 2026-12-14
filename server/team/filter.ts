// Filtro por usuário do modo equipe: o que cada pessoa recebe é montado campo a campo (lista positiva), nunca uma
// cópia do original com partes removidas. Campo novo do upstream não aparece no modo equipe até ser classificado
// aqui (constituição IV e V; revisão do plano).
//
// - agentes: só os das contas liberadas (o AgentInfo inteiro: tudo nele é do próprio agente), sem o pedido de
//   permissão, a pergunta pendente nem a marca de "dá para mandar mensagem";
// - salas: só as que têm algum agente visível neste snapshot (o nome, o caminho e a vaga de uma sala vazia não saem);
// - contas: só as liberadas, sem email nem organização;
// - meta: só versão, build, início e demo (fontes, terminal, mensagens, pty, atualizações e World ficam de fora);
// - feed: só itens com conta liberada; avisos: só os de um agente visível.
import type { AccountInfo, AgentInfo, FeedItem, Notice, OfficeSnapshot, RoomInfo } from '../../shared/types';
import { allows, type AccountSet } from './acl';

function room(r: RoomInfo): RoomInfo {
  const out: RoomInfo = { id: r.id, name: r.name, path: r.path, slot: r.slot, seed: r.seed, createdAt: r.createdAt };
  // ponytail: efeito de sala (ex.: evento do GitHub) não vai no modo equipe: não dá para atribuí-lo a uma conta.
  return out;
}

function account(a: AccountInfo): AccountInfo {
  const out: AccountInfo = {
    id: a.id,
    short: a.short,
    name: a.name,
    color: a.color,
    configDir: '',
    sessions: a.sessions,
    usageStatus: 'disabled',
  };
  if (a.provider) out.provider = a.provider;
  return out;
}

export function filterAgent(a: AgentInfo): AgentInfo {
  const { permission: _p, reply: _r, canMessage: _m, ...rest } = a;
  return rest;
}

/** O que o papel do usuário devolve ao recorte (server/team/actions.ts). */
export interface Extras {
  decorate(original: AgentInfo, mine: AgentInfo): AgentInfo;
  /** Alguma conta em que ele age: liga a caixa de mensagem da página. */
  messages: boolean;
}

export function filterSnapshot(snap: OfficeSnapshot, set: AccountSet, extras?: Extras): OfficeSnapshot {
  const agents = snap.agents.filter((a) => allows(set, a.account)).map((a) => (extras ? extras.decorate(a, filterAgent(a)) : filterAgent(a)));
  const roomIds = new Set(agents.map((a) => a.roomId));
  return {
    rev: snap.rev,
    serverTime: snap.serverTime,
    rooms: snap.rooms.filter((r) => roomIds.has(r.id)).map(room),
    agents,
    accounts: snap.accounts.filter((a) => allows(set, a.id)).map(account),
    meta: {
      demo: false,
      sources: [],
      startedAt: snap.meta.startedAt,
      ...(extras?.messages ? { messages: true } : {}),
      version: snap.meta.version,
      ...(snap.meta.build ? { build: snap.meta.build } : {}),
    },
  };
}

export function filterFeed(items: readonly FeedItem[], set: AccountSet): FeedItem[] {
  return items
    .filter((f) => allows(set, f.account))
    .map((f) => ({ id: f.id, agentId: f.agentId, roomId: f.roomId, agentName: f.agentName, roomName: f.roomName, account: f.account, activity: f.activity }));
}

/** Aviso só sai se for de um agente visível para o usuário (`visible`: ids dos agentes do snapshot filtrado). */
export function filterNotice(n: Notice, visible: ReadonlySet<string>): Notice | undefined {
  if (!n.agentId || !visible.has(n.agentId)) return undefined;
  const out: Notice = { id: n.id, level: n.level, text: n.text, agentId: n.agentId, at: n.at };
  if (n.roomId) out.roomId = n.roomId;
  return out;
}
