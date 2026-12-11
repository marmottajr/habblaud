// Minha equipe fixa. Cada membro tem a pasta equipe/<id>/: uma sessão aberta nela usa o nome e o visual dele.
// Para mudar nomes ou visual, edite TEAM. Puro: sem Node nem DOM.
import type { AppearanceParts } from './appearance';
import { hash32 } from './hash';

export interface TeamMember {
  id: string;
  name: string;
  look: 'f' | 'm';
  seed: number;
  parts: AppearanceParts;
}

const member = (id: string, name: string, look: 'f' | 'm', parts: AppearanceParts): TeamMember => ({ id, name, look, parts, seed: hash32(`equipe:${id}`) });

export const TEAM: readonly TeamMember[] = [
  member('maria', 'Maria', 'f', { hairStyle: 'long', hair: '#5a3620', top: '#c9578f', accessory: 'none', facialHair: 'none' }),
  member('anna', 'Anna', 'f', { hairStyle: 'bun', hair: '#e2bd58', top: '#4a9b5c', accessory: 'glasses', facialHair: 'none' }),
  member('kleyton', 'Kleyton', 'm', { hairStyle: 'short', hair: '#1d1a1c', top: '#2f7fb8', accessory: 'headphones', facialHair: 'beard' }),
];

/** O membro dono desta pasta de projeto (.../equipe/<id>), se for uma delas. */
export function teamMemberFor(path: string): TeamMember | undefined {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.at(-2)?.toLowerCase() !== 'equipe') return undefined;
  return TEAM.find((m) => m.id === parts.at(-1)?.toLowerCase());
}
