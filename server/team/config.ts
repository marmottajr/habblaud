// Configuração do modo equipe (servidor central, só leitura; specs/001-modo-central-equipe/contracts/central-http.md).
// Sem HABBLAUD_TEAM, nada disto existe e o servidor é o do upstream. Com ele, o servidor só sobe com tudo o que a
// segurança exige: Access (time e AUD), ACL, IPs do cloudflared, porta principal no loopback, porta remota, World e
// eventos externos desligados. Configuração incompleta = erro (falha fecha), nunca um modo "meio ligado".
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { tr } from '../../shared/i18n';
import { normalizeIp } from '../http/remote';

export interface TeamConfig {
  port: number;
  host: string;
  accessTeam: string;
  accessAud: string;
  aclFile: string;
  allowedPeers: ReadonlySet<string>;
  /** Pasta com as cópias de Agents/agent-<uuid>/AGENTS.md do OpenBot; ausente = sem nomes do OpenBot. */
  openbotAgents?: string;
  paperclip?: { url: string; token: string; sectorsFile?: string };
  /** Ações sobre os agentes do Paperclip (specs/002-acoes-equipe/); a chave é a de cada pessoa, na ACL. */
  actions?: { origin: string; publicUrl?: string };
}

/** O que do servidor o modo equipe confere antes de ligar. */
export interface TeamPreconditions {
  host: string;
  remote: boolean;
  world: boolean;
  external: boolean;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);
const TEAM_DOMAIN = /^[a-z0-9-]+\.cloudflareaccess\.com$/;

export function parseTeamConfig(
  env: NodeJS.ProcessEnv,
  pre: TeamPreconditions,
  read: (file: string) => string = (f) => readFileSync(f, 'utf8'),
): { config?: TeamConfig; error?: string } {
  const on = env.HABBLAUD_TEAM?.trim();
  if (!on || on === '0') return {};
  const need = (name: string): string | undefined => env[name]?.trim() || undefined;
  const accessTeam = need('HABBLAUD_TEAM_ACCESS_TEAM')?.toLowerCase();
  const accessAud = need('HABBLAUD_TEAM_ACCESS_AUD');
  const aclFile = need('HABBLAUD_TEAM_ACL');
  if (!accessTeam || !accessAud || !aclFile) return { error: tr('modo equipe: faltam HABBLAUD_TEAM_ACCESS_TEAM, HABBLAUD_TEAM_ACCESS_AUD ou HABBLAUD_TEAM_ACL') };
  if (!TEAM_DOMAIN.test(accessTeam)) return { error: tr('modo equipe: HABBLAUD_TEAM_ACCESS_TEAM precisa ser <time>.cloudflareaccess.com') };
  const peers = new Set<string>();
  for (const raw of (env.HABBLAUD_TEAM_PEERS ?? '').split(',')) {
    const ip = normalizeIp(raw.trim());
    if (ip && isIP(ip)) peers.add(ip);
  }
  if (!peers.size) return { error: tr('modo equipe: HABBLAUD_TEAM_PEERS precisa dos IPs do cloudflared') };
  if (!LOOPBACK.has(pre.host)) return { error: tr('modo equipe: a porta principal precisa ficar no loopback (HABBLAUD_HOST)') };
  if (pre.remote) return { error: tr('modo equipe: desligue o acesso remoto (HABBLAUD_REMOTE_*)') };
  if (pre.world) return { error: tr('modo equipe: desligue o Habblaud World (HABBLAUD_WORLD=0)') };
  if (pre.external) return { error: tr('modo equipe: desligue os agentes externos (HABBLAUD_EXTERNAL=0)') };
  const rawPort = Number.parseInt(env.HABBLAUD_TEAM_PORT ?? '', 10);
  const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort < 65536 ? rawPort : 4749;
  const host = need('HABBLAUD_TEAM_HOST') ?? '0.0.0.0';
  const config: TeamConfig = { port, host, accessTeam, accessAud, aclFile, allowedPeers: peers };
  const openbot = need('HABBLAUD_TEAM_OPENBOT_AGENTS');
  if (openbot) config.openbotAgents = openbot;
  const url = need('HABBLAUD_PAPERCLIP_URL');
  if (url) {
    const tokenFile = need('HABBLAUD_PAPERCLIP_TOKEN_FILE');
    if (!tokenFile) return { error: tr('modo equipe: HABBLAUD_PAPERCLIP_URL precisa de HABBLAUD_PAPERCLIP_TOKEN_FILE') };
    let token = '';
    try {
      token = read(tokenFile).trim();
    } catch {
      token = '';
    }
    if (!token) return { error: tr('modo equipe: não consegui ler a chave do Paperclip em HABBLAUD_PAPERCLIP_TOKEN_FILE') };
    if (!/^https?:\/\/[^/]+$/.test(url.replace(/\/+$/, ''))) return { error: tr('modo equipe: HABBLAUD_PAPERCLIP_URL precisa ser só o endereço base (ex.: http://127.0.0.1:3100)') };
    const sectorsFile = need('HABBLAUD_PAPERCLIP_SECTORS_FILE');
    config.paperclip = { url: url.replace(/\/+$/, ''), token, ...(sectorsFile ? { sectorsFile } : {}) };
  }
  if (need('HABBLAUD_PAPERCLIP_ACTIONS') === '1') {
    if (!config.paperclip) return { error: tr('modo equipe: as ações precisam de HABBLAUD_PAPERCLIP_URL') };
    const origin = need('HABBLAUD_TEAM_ORIGIN')?.replace(/\/+$/, '');
    if (!origin || !/^https:\/\/[^/]+$/.test(origin)) return { error: tr('modo equipe: as ações precisam de HABBLAUD_TEAM_ORIGIN (ex.: https://escritorio.example.com)') };
    const publicUrl = need('HABBLAUD_PAPERCLIP_PUBLIC_URL')?.replace(/\/+$/, '');
    if (publicUrl && !/^https:\/\/[^/]+$/.test(publicUrl)) return { error: tr('modo equipe: HABBLAUD_PAPERCLIP_PUBLIC_URL precisa ser só o endereço base, em https') };
    config.actions = { origin, ...(publicUrl ? { publicUrl } : {}) };
  }
  return { config };
}
