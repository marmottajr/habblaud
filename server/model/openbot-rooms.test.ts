import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { buildOpenBotRoomMap, OpenBotRooms, readOpenBotDb, type OpenBotAgent, type OpenBotChannel } from './openbot-rooms';

const WS = (id: string) => `/home/u/OpenBot/Agents/${id}`;
const agents: OpenBotAgent[] = [
  { id: 'a-hal', workspacePath: WS('a-hal') },
  { id: 'a-abr', workspacePath: WS('a-abr') },
  { id: 'a-tl', workspacePath: WS('a-tl') },
  { id: 'a-portal', workspacePath: WS('a-portal') },
  { id: 'a-solo', workspacePath: WS('a-solo') },
];
const channels: OpenBotChannel[] = [
  { id: 'c1', name: 'Abratens', archived: false, leadAgentId: 'a-abr', memberIds: ['a-abr', 'a-tl', 'a-hal'], folders: ['/home/u/Projetos/Abratens'] },
  { id: 'c2', name: 'Homelab', archived: false, leadAgentId: 'a-hal', memberIds: ['a-hal', 'a-tl'], folders: ['/home/u/Vault/homelab'] },
  { id: 'c3', name: 'Portal Dados Abertos', archived: false, leadAgentId: 'a-portal', memberIds: ['a-portal'], folders: [] },
  { id: 'c4', name: 'Antigo', archived: true, leadAgentId: 'a-solo', memberIds: ['a-solo'], folders: ['/home/u/Projetos/antigo'] },
];

describe('buildOpenBotRoomMap', () => {
  const map = buildOpenBotRoomMap(agents, channels);

  it('leva o líder para a sala do canal, na pasta do canal e com o nome do canal', () => {
    expect(map.redirects.get(WS('a-abr').toLowerCase())).toEqual({ path: '/home/u/Projetos/Abratens', name: 'Abratens' });
    expect(map.names.get('/home/u/projetos/abratens')).toBe('Abratens');
  });

  it('agente líder de um canal fica nele mesmo sendo membro de outros', () => {
    expect(map.redirects.get(WS('a-hal').toLowerCase())?.name).toBe('Homelab');
  });

  it('membro de vários canais sem liderar nenhum continua na própria sala', () => {
    expect(map.redirects.has(WS('a-tl').toLowerCase())).toBe(false);
  });

  it('canal sem pasta usa o workspace do líder como sala, com o nome do canal', () => {
    expect(map.redirects.get(WS('a-portal').toLowerCase())).toEqual({ path: WS('a-portal'), name: 'Portal Dados Abertos' });
    expect(map.names.get(WS('a-portal').toLowerCase())).toBe('Portal Dados Abertos');
  });

  it('ignora canais arquivados', () => {
    expect(map.redirects.has(WS('a-solo').toLowerCase())).toBe(false);
    expect(map.names.has('/home/u/projetos/antigo')).toBe(false);
  });

  it('membro de um único canal vai para ele', () => {
    const m = buildOpenBotRoomMap(
      [{ id: 'x', workspacePath: WS('x') }, { id: 'y', workspacePath: WS('y') }],
      [{ id: 'c', name: 'Canal', archived: false, leadAgentId: 'x', memberIds: ['x', 'y'], folders: [] }],
    );
    expect(m.redirects.get(WS('y').toLowerCase())).toEqual({ path: WS('x'), name: 'Canal' });
  });
});

describe('OpenBotRooms', () => {
  it('redireciona a pasta do agente e as subpastas dela, e devolve o nome da sala', () => {
    const rooms = new OpenBotRooms({ dbPath: '/x/openbot.db', read: () => ({ agents, channels }), mtime: () => 1 });
    expect(rooms.refresh()).toBe(true);
    expect(rooms.redirect(`${WS('a-abr')}/`)).toBe('/home/u/Projetos/Abratens');
    expect(rooms.redirect(`${WS('a-abr')}/lab/sub`)).toBe('/home/u/Projetos/Abratens');
    expect(rooms.redirect(`${WS('a-abr')}-outro`)).toBeUndefined();
    expect(rooms.redirect('/home/u/Projetos/Abratens')).toBeUndefined();
    expect(rooms.roomName('/home/u/Projetos/Abratens/')).toBe('Abratens');
  });

  it('só relê quando o banco muda e fica vazio quando a leitura falha', () => {
    let mtime = 1;
    let calls = 0;
    let fail = false;
    const rooms = new OpenBotRooms({
      dbPath: '/x/openbot.db',
      read: () => {
        calls++;
        if (fail) throw new Error('locked');
        return { agents, channels };
      },
      mtime: () => mtime,
    });
    expect(rooms.refresh()).toBe(true);
    expect(rooms.refresh()).toBe(false);
    expect(calls).toBe(1);
    mtime = 2;
    fail = true;
    expect(rooms.refresh()).toBe(true);
    expect(rooms.redirect(WS('a-abr'))).toBeUndefined();
  });

  it('sem banco não faz nada', () => {
    const rooms = new OpenBotRooms({ dbPath: '/x/openbot.db', read: () => ({ agents, channels }), mtime: () => undefined });
    expect(rooms.refresh()).toBe(false);
    expect(rooms.redirect(WS('a-abr'))).toBeUndefined();
  });
});

describe('readOpenBotDb', () => {
  it('lê agentes e canais das projeções do OpenBot', () => {
    const dir = mkdtempSync(join(tmpdir(), 'habblaud-openbot-'));
    try {
      const file = join(dir, 'openbot.db');
      const db = new DatabaseSync(file);
      db.exec('create table projection_agents (agent_id text, agent_json text)');
      db.exec('create table projection_channels (channel_id text, channel_json text)');
      db.prepare('insert into projection_agents values (?, ?)').run('a-abr', JSON.stringify({ id: 'a-abr', name: 'HAL', workspacePath: WS('a-abr') }));
      db.prepare('insert into projection_agents values (?, ?)').run('a-sem', JSON.stringify({ id: 'a-sem' }));
      db.prepare('insert into projection_channels values (?, ?)').run(
        'c1',
        JSON.stringify({ id: 'c1', name: 'Abratens', archived: false, leadAgentId: 'a-abr', members: [{ agentId: 'a-abr' }], folders: ['/p/abr'] }),
      );
      db.prepare('insert into projection_channels values (?, ?)').run('c2', '{"id":"c2"');
      db.close();
      expect(readOpenBotDb(file)).toEqual({
        agents: [{ id: 'a-abr', workspacePath: WS('a-abr') }],
        channels: [{ id: 'c1', name: 'Abratens', archived: false, leadAgentId: 'a-abr', memberIds: ['a-abr'], folders: ['/p/abr'] }],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
