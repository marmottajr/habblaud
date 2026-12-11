// A sala da equipe fixa (shared/team.ts), montada só no navegador: quem não tem sessão aberta aparece parado, sem
// executar nada; quem tem, vem para a sala com a sessão real. O servidor e o Habblaud World não veem os parados.
import { hash32 } from '../../shared/hash';
import { tr } from '../../shared/i18n';
import { TEAM, teamMemberFor } from '../../shared/team';
import type { AgentInfo, FeedItem, Notice, OfficeSnapshot, RoomInfo } from '../../shared/types';

const ROOM_ID = 'equipe:escritorio';

/** O snapshot do servidor com a equipe reunida numa sala só. */
export function withTeam(snap: OfficeSnapshot, since: number): OfficeSnapshot {
  const teamRooms = new Set(snap.rooms.filter((r) => teamMemberFor(r.path)).map((r) => r.id));
  const live = snap.agents.map((a) => (teamRooms.has(a.roomId) ? { ...a, roomId: ROOM_ID } : a));
  const present = new Set(live.filter((a) => a.roomId === ROOM_ID && a.kind === 'main').map((a) => a.name));
  const waiting: AgentInfo[] = TEAM.filter((m) => !present.has(m.name)).map((m) => {
    const id = `equipe:${m.id}`;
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
      seed: m.seed,
      parts: m.parts,
    };
  });
  const room: RoomInfo = { id: ROOM_ID, name: tr('Escritório IA'), path: ROOM_ID, slot: -1, seed: hash32(ROOM_ID), createdAt: since };
  return { ...snap, rooms: [room, ...snap.rooms.filter((r) => !teamRooms.has(r.id))], agents: [...waiting, ...live] };
}

/** Linha do feed de quem está na pasta de um membro: aponta para a sala da equipe. */
export function teamFeedItem(item: FeedItem): FeedItem {
  return teamMemberFor(item.roomId) ? { ...item, roomId: ROOM_ID, roomName: tr('Escritório IA') } : item;
}

/** Aviso na tela: idem. */
export function teamNotice(notice: Notice): Notice {
  return teamMemberFor(notice.roomId ?? '') ? { ...notice, roomId: ROOM_ID } : notice;
}
