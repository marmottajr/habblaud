// Minha equipe fixa: sempre no escritório. Sem sessão aberta, o personagem é só visual e não executa nada.
// Com uma sessão do Claude Code aberta em agentes/<nome>, a sessão real assume o lugar dele (terminal, mensagens
// e permissões funcionam). Tudo acontece no navegador: o servidor, o Habblaud World e as estatísticas não mudam.
// Para mudar nomes ou visual, edite TEAM (e o nome da pasta em agentes/). Os comandos ficam no CLAUDE.md de cada um.
import type { AppearanceParts } from '../../shared/appearance';
import { hash32 } from '../../shared/hash';
import { tr } from '../../shared/i18n';
import type { AgentInfo, FeedItem, Notice, OfficeSnapshot, RoomInfo } from '../../shared/types';

interface Member {
  name: string;
  look: 'f' | 'm';
  parts: AppearanceParts;
}

const TEAM: readonly Member[] = [
  { name: 'Maria', look: 'f', parts: { hairStyle: 'long', hair: '#5a3620', top: '#c9578f', accessory: 'none', facialHair: 'none' } },
  { name: 'Anna', look: 'f', parts: { hairStyle: 'bun', hair: '#e2bd58', top: '#4a9b5c', accessory: 'glasses', facialHair: 'none' } },
  { name: 'Kleyton', look: 'm', parts: { hairStyle: 'short', hair: '#1d1a1c', top: '#2f7fb8', accessory: 'headphones', facialHair: 'beard' } },
];

const ROOM_ID = 'equipe:escritorio';

/** Integrante cuja pasta (agentes/<nome>) é a sala informada, se for uma. */
function memberOf(roomId: string | undefined): Member | undefined {
  const folder = /[\\/]agentes[\\/]([^\\/]+)$/.exec(roomId ?? '')?.[1]?.toLowerCase();
  return TEAM.find((m) => m.name.toLowerCase() === folder);
}

function placeholder(m: Member, since: number): AgentInfo {
  const id = `equipe:${m.name.toLowerCase()}`;
  return {
    id,
    kind: 'main',
    roomId: ROOM_ID,
    name: m.name,
    look: m.look,
    role: tr('Ação a definir'),
    sessionId: id,
    account: 'equipe',
    status: 'idle',
    recent: [],
    tasks: [],
    startedAt: since,
    lastEventAt: since,
    statusSince: since,
    stats: { toolCalls: 0, tokensIn: 0, tokensOut: 0, subagents: 0 },
    seed: hash32(id),
    parts: m.parts,
  };
}

/** O snapshot do servidor mais a sala da equipe, com as sessões reais no lugar dos personagens parados. */
export function withTeam(snap: OfficeSnapshot, since: number): OfficeSnapshot {
  const room: RoomInfo = { id: ROOM_ID, name: tr('Escritório IA'), path: ROOM_ID, slot: -1, seed: hash32(ROOM_ID), createdAt: since };
  const present = new Set<string>();
  const live = snap.agents.map((a): AgentInfo => {
    const m = memberOf(a.roomId);
    if (!m) return a;
    // A primeira sessão principal da pasta é o integrante; subagentes e sessões extras só mudam de sala.
    if (a.kind !== 'main' || present.has(m.name)) return { ...a, roomId: ROOM_ID };
    present.add(m.name);
    return { ...a, roomId: ROOM_ID, name: m.name, look: m.look, seed: hash32(`equipe:${m.name.toLowerCase()}`), parts: m.parts };
  });
  const waiting = TEAM.filter((m) => !present.has(m.name)).map((m) => placeholder(m, since));
  const rooms = snap.rooms.filter((r) => !memberOf(r.id));
  return { ...snap, rooms: [room, ...rooms], agents: [...waiting, ...live] };
}

/** Linha do feed com o nome e a sala da equipe. */
export function teamFeedItem(item: FeedItem): FeedItem {
  const m = memberOf(item.roomId);
  // O id de um subagente é "<sessão>:<agente>"; o nome dele continua o do servidor.
  if (!m) return item;
  return { ...item, roomId: ROOM_ID, roomName: tr('Escritório IA') };
}

/** Aviso na tela: aponta para a sala da equipe. */
export function teamNotice(notice: Notice): Notice {
  return memberOf(notice.roomId) ? { ...notice, roomId: ROOM_ID } : notice;
}
