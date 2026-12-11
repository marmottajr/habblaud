// Minha equipe fixa: personagens só visuais, sempre no escritório, sem sessão por trás e sem executar nada.
// Entram no snapshot apenas no navegador, então o servidor, o Habblaud World e as estatísticas não os veem.
// Para mudar nomes ou visual, edite TEAM. As ações de cada um ainda serão definidas.
import type { AppearanceParts } from '../../shared/appearance';
import { hash32 } from '../../shared/hash';
import { tr } from '../../shared/i18n';
import type { AgentInfo, OfficeSnapshot, RoomInfo } from '../../shared/types';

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

/** O snapshot do servidor mais a sala da equipe fixa. */
export function withTeam(snap: OfficeSnapshot, since: number): OfficeSnapshot {
  const room: RoomInfo = { id: ROOM_ID, name: tr('Escritório IA'), path: ROOM_ID, slot: -1, seed: hash32(ROOM_ID), createdAt: since };
  const agents: AgentInfo[] = TEAM.map((m) => {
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
  });
  return { ...snap, rooms: [room, ...snap.rooms], agents: [...agents, ...snap.agents] };
}
