// Servidor do Habblaud: observa as sessões abertas do Claude Code (todas as contas),
// mantém o modelo do escritório e transmite via SSE. Sem dependências de runtime.
//   npm run dev    -> tsx server/index.ts --dev (Vite em middleware mode, HMR no mesmo servidor)
//   npm run demo   -> idem, com --demo (simulador ligado, como HABBLAUD_DEMO=1)
//   npm start      -> node dist/server/index.js (serve dist/client)
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { basename, dirname, join } from 'node:path';
import { codexDirsRefused, isDefaultDir } from './accounts/detect';
import { AccountsService } from './accounts/service';
import { codexAppServerOffReason, isTruthy, loadConfig, messagesOffReason, terminalOffReason, worldSocketUrl } from './config';
import { createApiHandler, sendJson } from './http/app';
import { createRequestGuard, isLoopbackHost } from './http/guard';
import { createRemoteGate, isRemoteRequest, loadSecret, RemoteSessions, startRemoteListener, type RemoteListener } from './http/remote';
import { Hub } from './http/sse';
import { createBrandHandler } from './http/brand';
import { createStaticHandler } from './http/static';
import { TerminalStreams } from './http/terminal';
import { createTimelineHandler } from './http/timeline';
import { TIMELINE_DIR, TimelineRecorder } from './history/timeline';
import { DayStatsService } from './history/daystats';
import { describeStateMigration, legacyEnvWarning, migrateLegacyStateDir } from './legacy';
import { errMsg, log } from './log';
import { NameStore } from './model/names';
import { Office } from './model/office';
import { RoomAliases } from './model/room-aliases';
import { createPtyRoutes } from './http/pty';
import { claudeBinFrom, isExecutableFile, loadPty, PtyManager, type ScreenFactory, type SpawnPty } from './pty/manager';
import { loadHeadlessScreen } from './pty/screen';
import { openMainAgent, SessionHistory } from './sources/history';
import { HistorySet, SourceSet } from './sources/source';
import { createPermissionRoutes } from './permissions/http';
import { NEEDS_YOU, noticePush } from './push/notices';
import { createPushRoutes } from './push/routes';
import { createPushService } from './push/service';
import { PermissionRegistry } from './permissions/registry';
import { codexAccountOf } from './codex/http';
import { HOOK_KEY_FILE, loadHookKey } from './codex/key';
import { createCodexQueueRunner, findCodexBin } from './messages/codex';
import { createMessageRoutes } from './messages/http';
import { MessageRegistry } from './messages/registry';
import { CodexAppServerService } from './sources/codex/appserver/service';
import type { CodexLive } from './sources/codex/live';
import { ClaudeWatcher } from './sources/watcher';
import { discoverCodexDirs } from './sources/codex/accounts';
import { CodexHistory } from './sources/codex/history';
import { CodexSource } from './sources/codex/source';
import { discoverGrokDirs } from './sources/grok/accounts';
import { GrokSource } from './sources/grok/source';
import { OpenCodeSource } from './sources/opencode/source';
import { ExternalSource } from './sources/external/source';
import { createPaperclipGet, PaperclipSource } from './sources/paperclip/source';
import { TeamPeople } from './team/people';
import { parseSectors, type Sectors } from './sources/paperclip/sectors';
import { createPaperclipCall, createPaperclipFiles, createPaperclipPost, PaperclipActions } from './sources/paperclip/actions';
import { TeamActions } from './team/actions';
import { TeamInbox } from './team/inbox';
import { createAudit } from './team/audit';
import { parseTeamConfig } from './team/config';
import { AccessVerifier } from './team/access-jwt';
import { AclFile } from './team/acl';
import { TeamHttp } from './team/http';
import { OpenBotIdentity } from './team/identity';
import { createBuildReader, readBuildInfo } from './build';
import { UpdateChecker } from './updates/checker';
import { getLocale, tr } from '../shared/i18n';
import type { PermissionRequestInfo, PlainExplanation } from '../shared/types';
import type { WorldLocale } from '../shared/world/protocol';
import { createCliRunner, createOpener, SpawnService } from './spawn/spawn';
import { runnableClaudeBin } from './claude-bin';
import { createClaudeRefiner } from './permissions/explain-claude';
import { AttachmentStore, attachmentsRoot, pruneAttachments, writeAttachments } from './spawn/attachments';
import { recentFolders } from './spawn/folders';
import { isDemoId } from '../shared/timeline';
import { DictationService } from './dictation/dictation';
import { createWhisperTranscriber, findWhisper } from './dictation/whisper';
import { DeliveryIndex } from './deliveries/deliveries';
import { FileFetcher } from './deliveries/fetcher';
import type { AgentInfo } from '../shared/types';
import { WorldClient } from './world/client';
import { createWorldRoutes } from './world/http';
import { WorldService } from './world/service';
import { WorldSettingsStore } from './world/settings';
import { OwnerSocial } from './world/social';
import { BuildingTokens } from './world/tokens';
import { BuildingUplink } from './world/uplink';
import { WorldViewer } from './world/viewer';
import { createProjectSizes } from './projects/sizes';
import { groupProjects } from '../shared/projects';

const config = loadConfig();
const startedAt = Date.now();

// Nome antigo (CodeTown, até a 0.3.2): leva ~/.codetown para ~/.habblaud antes de ler qualquer estado e avisa
// das variáveis CODETOWN_* que não valem mais. No Docker, quem migra é o docker:up.
if (!config.inDocker) {
  const r = migrateLegacyStateDir(config.home);
  const msg = describeStateMigration(r);
  if (msg) (r.error ? log.warn : log.info)(msg);
}
const legacyEnv = legacyEnvWarning(Object.keys(process.env));
if (legacyEnv) log.warn(legacyEnv);

const names = new NameStore(join(config.dataDir, 'names.json'));
names.load();
// Nomes de sala escolhidos pelo usuário (botão direito > Renomear).
const roomAliases = new RoomAliases(join(config.dataDir, 'rooms.json'));
roomAliases.load();

// Office, contas e fontes de agentes se referenciam (avisos de mudança / fontes): ligação tardia.
const late: { people?: TeamPeople; office?: Office; agents?: SourceSet; permissions?: PermissionRegistry; messages?: MessageRegistry; codexAppServer?: CodexAppServerService; ptys?: PtyManager; ptyOff?: string; paperclip?: PaperclipSource } = {};
// Versão nova: consulta a release mais recente no GitHub a cada 6 h (HABBLAUD_UPDATE_CHECK=0 desliga).
const updates = new UpdateChecker({
  current: config.version,
  repo: config.repo,
  enabled: config.updateCheck,
  file: join(config.dataDir, 'updates.json'),
  onChange: () => late.office?.markDirty(),
});
updates.load();
// Habblaud World (server/world/): a conta e o personagem neste computador. Ligado por padrão (server.habblaud.com, ou
// HABBLAUD_WORLD_URL); nada sai do computador antes de a pessoa criar a conta e entrar. HABBLAUD_WORLD=0 esconde tudo
// (rotas 404 e nada na interface); uma HABBLAUD_WORLD_URL recusada deixa o recurso desligado.
const worldStore = new WorldSettingsStore(join(config.dataDir, 'world.json'));
if (config.world.enabled && config.world.url) worldStore.load();
// O social leve do dono (world/social.ts): likes do dia, "enquanto você estava fora", batidas na porta e bloqueados.
const worldSocial = config.world.enabled ? new OwnerSocial({ session: () => worldStore.get()?.deviceId, onChange: () => late.office?.markDirty() }) : undefined;
const world = config.world.enabled
  ? new WorldService({
      config: config.world,
      terminal: config.terminal,
      store: worldStore,
      client: config.world.url ? new WorldClient({ baseUrl: config.world.url, version: config.version }) : undefined,
      onChange: () => late.office?.markDirty(),
      social: worldSocial,
    })
  : undefined;
const accounts = new AccountsService({
  dirs: config.claudeDirs,
  home: config.home,
  env: process.env,
  usageDir: config.usageDir,
  onChange: () => late.office?.markDirty(),
});
// Modo equipe (server/team/): servidor central, só leitura, atrás do Cloudflare Access. Configuração incompleta
// derruba o boot (falha fecha).
const teamParsed = parseTeamConfig(process.env, { host: config.host, remote: !!config.remote, world: config.world.enabled, external: config.external });
if (teamParsed.error) {
  log.error(teamParsed.error);
  process.exit(1);
}
const team = teamParsed.config;
const openbotIdentity = team?.openbotAgents ? new OpenBotIdentity(team.openbotAgents) : undefined;
const office = new Office({
  names,
  roomAlias: (path) => roomAliases.get(path) ?? openbotIdentity?.resolve(path)?.name,
  identity: openbotIdentity ? (cwd) => openbotIdentity.resolve(cwd) : undefined,
  // Modo equipe: título de sessão vira nome de sala e vazaria entre contas na mesma pasta.
  roomTitles: team ? false : config.roomTitles,
  version: config.version,
  // No modo dev o Vite serve o cliente direto do código-fonte: não há build para comparar.
  build: config.dev ? undefined : createBuildReader(config.rootDir),
  startedAt,
  accounts: (sessions) => accounts.list(sessions),
  sources: () => late.agents?.sources() ?? [],
  accountName: (id) => accounts.find(id)?.detected.name,
  terminal: config.terminal,
  // No modo equipe as aprovações pendentes do Paperclip entram como pedidos (server/sources/paperclip/source.ts).
  permissions: () => new Map([...(late.permissions?.snapshot() ?? []), ...(late.paperclip?.permissions() ?? [])]),
  messages: config.messages ? () => late.messages?.reachable() ?? new Set() : undefined,
  ptys: () => (late.ptys ? { status: late.ptys.status(), list: late.ptys.list() } : { status: { enabled: false, reason: late.ptyOff ?? tr('desligado') }, list: [] }),
  updates: () => updates.status(),
  world: () => world?.meta() ?? { enabled: false, configured: false, state: 'off' },
});
// Fontes de agentes, uma por ferramenta (sources/source.ts): a do Claude Code e, depois dela, a do Codex (quando há
// pastas do Codex; HABBLAUD_CODEX=0 desliga), com o histórico dela no HistorySet abaixo e as contas registradas por
// ela mesma (accounts.setProviderAccounts). `codex` também recebe os eventos dos hooks do Codex (CodexLive).
// Modo equipe: as pastas do Claude Code vêm de outra VM (Syncthing) e os PIDs delas não existem aqui; sem conferir o
// PID, como no Docker (o registro some quando a sessão fecha). Registro parado há 12 h sai (origem caiu sem apagar).
// ponytail: idade do arquivo; sessão ociosa por mais de 12 h some também. Batimento da origem se isso incomodar.
const claude = new ClaudeWatcher({ accounts, office, inDocker: config.inDocker || !!team, registryMaxAgeMs: team ? 12 * 3_600_000 : undefined });
const agents = new SourceSet([claude]);
const codexDirs = config.codex ? discoverCodexDirs(process.env, config.home) : [];
// O turno de cada thread vai ao canal paralelo (criado mais abaixo, só com ele ligado), que solta a thread de um TUI
// fechado: lido na hora de cada aviso, pela ligação tardia.
const codex = codexDirs.length
  ? new CodexSource({ accounts, office, dirs: codexDirs, env: process.env, home: config.home, onTurn: (a, t, open) => late.codexAppServer?.setTurnOpen(a, t, open) })
  : undefined;
if (codex) agents.add(codex);
// Fonte do Grok Build (CLI `grok`, sources/grok/): pastas ~/.grok* / GROK_HOME; HABBLAUD_GROK=0 desliga. Sem pasta, não entra.
const grokDirs = config.grok ? discoverGrokDirs(process.env, config.home) : [];
const grok = grokDirs.length ? new GrokSource({ accounts, office, dirs: grokDirs, env: process.env, home: config.home }) : undefined;
if (grok) agents.add(grok);
// Fonte do OpenCode (sources/opencode/): desligada por padrão; liga com HABBLAUD_OPENCODE_URL (ver config.ts).
const opencode = config.opencode ? new OpenCodeSource({ accounts, office, config: config.opencode }) : undefined;
if (opencode) agents.add(opencode);
// Eventos dos hooks do Codex (POST /api/codex/events, mod/habblaud-codex/hook.mjs): vão para a fonte do Codex ao vivo
// (CodexLive); sem ela (nenhuma pasta do Codex ou HABBLAUD_CODEX=0) a rota responde {ok: false}.
const codexLive: CodexLive | undefined = codex;
// Agentes externos (ferramentas sem suporte próprio): entram por POST /api/external/events;
// HABBLAUD_EXTERNAL=0 desliga (a rota responde 404).
const external = config.external ? new ExternalSource({ accounts, office, ttlMin: config.externalTtlMin }) : undefined;
if (external) agents.add(external);
// Setores do Paperclip: arquivo relido a cada rodada; arquivo ruim mantém o último bom e avisa uma vez.
let lastSectors: Sectors | undefined;
let sectorsWarned = false;
const readSectors = (file: string) => (): Sectors | undefined => {
  try {
    const next = parseSectors(readFileSync(file, 'utf8'));
    if (!next) throw new Error(tr('formato inválido'));
    lastSectors = next;
    sectorsWarned = false;
  } catch (e) {
    if (!sectorsWarned) log.warn(tr('Paperclip: não deu para ler os setores ({0}); fica o último bom.', [e instanceof Error ? e.message : String(e)]));
    sectorsWarned = true;
  }
  return lastSectors;
};
// Agentes do Paperclip (modo equipe): pela API dele, só leitura (sources/paperclip/source.ts).
const paperclip = team?.paperclip
  ? new PaperclipSource({
      accounts,
      office,
      get: createPaperclipGet(team.paperclip.url, team.paperclip.token),
      // Nome que muda com a lista de empresas (prefixo da empresa quando há mais de uma): recalcula as salas já abertas.
      nameRoom: (path, name) => {
        if (roomAliases.setDefault(path, name)) office.refreshRoomNames();
      },
      warn: (m) => log.warn(m),
      showPaused: !!team.actions,
      // Pessoas da equipe como bonecos (specs/006-pessoas-no-escritorio), ligadas abaixo com a porta da equipe.
      people: async () => late.people?.list() ?? [],
      ...(team.paperclip.sectorsFile ? { sectors: readSectors(team.paperclip.sectorsFile) } : {}),
    })
  : undefined;
if (paperclip) agents.add(paperclip);
late.paperclip = paperclip;
// Chave local do hook do Codex (codex/key.ts), só com o Codex no escritório: a prova das chamadas do hook que não vêm
// pelo loopback (no Docker, todas). Fora do Docker, ~/.habblaud/codex-hook.key (a pasta do codex-hook.json que o hook lê),
// criada se faltar, depois da migração do ~/.codetown lá em cima; no Docker, só lida do arquivo que o docker:up monta
// (HABBLAUD_CODEX_HOOK_KEY, terminado em codex-hook.key).
function loadCodexHookKey(): Buffer | undefined {
  if (!config.inDocker) return loadHookKey(join(config.home, '.habblaud'), { create: true });
  const file = process.env.HABBLAUD_CODEX_HOOK_KEY?.trim();
  return file && basename(file) === HOOK_KEY_FILE ? loadHookKey(dirname(file)) : undefined;
}
const codexHookKey = codex ? loadCodexHookKey() : undefined;
if (codex && !codexHookKey) {
  log.warn(
    config.inDocker
      ? tr('Codex: sem a chave do hook (HABBLAUD_CODEX_HOOK_KEY); os eventos do hook do Codex vão ser recusados no container. Rode o npm run docker:up de novo.')
      : tr('Codex: não consegui ler nem criar {0} (precisa ter 32 bytes; apague para recriar); as chamadas do hook do Codex só valem pelo loopback.', [join(config.home, '.habblaud', HOOK_KEY_FILE)]),
  );
}
late.office = office;
late.agents = agents;
// Página que pode responder pelo escritório: Host local na porta local; na remota, só com permissions liberado.
const hub = new Hub(office, {
  canAnswer: (req) => (isRemoteRequest(req) ? !!config.remote?.allow.has('permissions') : isLoopbackHost(req.headers.host)),
});
// "Meu dia": amostra o escritório a cada segundo e persiste em <dataDir>/stats/ (ver history/daystats.ts).
const stats = new DayStatsService({ dir: join(config.dataDir, 'stats'), snapshot: () => hub.current() });
stats.load();
// O prédio no Habblaud World (world/uplink.ts): só com o servidor do mundo aceito. Conecta sozinho com a conta aprovada, o
// personagem criado, a trava do terminal e sem pausa; o pacote sai só da projeção (shared/world/projection.ts).
const worldTokens = new BuildingTokens({ stats });
const worldUplink =
  world && config.world.url
    ? new BuildingUplink({
        url: worldSocketUrl(config.world.url),
        version: config.version,
        build: () => {
          const b = readBuildInfo(config.rootDir);
          return { commit: b.commit, dirty: b.dirty };
        },
        locale: () => getLocale() as WorldLocale,
        store: worldStore,
        canAct: () => config.terminal,
        agents: () => office.list(),
        subscribe: (cb) => office.onChange(cb),
        booting: () => office.isBooting(),
        tokens: () => worldTokens.read(),
        lastFile: join(config.dataDir, 'world-last-uplink.json'),
        onGoodbye: (reason) => world.goodbye(reason),
        onLeft: () => world.leftElsewhere(),
        onChange: () => office.markDirty(),
      })
    : undefined;
if (world && worldUplink) world.attachUplink(worldUplink);
// A cena Mundo (world/viewer.ts): a cidade pela mesma conexão do prédio, só com a cena aberta no navegador.
const worldViewer = worldUplink ? new WorldViewer() : undefined;
if (worldUplink && worldViewer) {
  worldViewer.attach(worldUplink);
  worldUplink.attachCity(worldViewer);
}
if (worldUplink && worldSocial) {
  worldSocial.attach(worldUplink);
  worldUplink.attachOwner(worldSocial);
}
// Terminal: só existe com bind local (ver terminalOffReason em config.ts).
// Cada agente com o parser da ferramenta dele (o do Claude Code por padrão).
const terminals = config.terminal
  ? new TerminalStreams({ office, transcriptPathOf: (id) => agents.transcriptPathOf(id), parserFor: (id) => agents.parserFor(id) })
  : undefined;
// Histórico do terminal (sessões recentes, abertas ou encerradas, de todas as ferramentas): mesma trava.
const history = config.terminal
  ? new HistorySet([new SessionHistory({ accounts: () => accounts.entries(), openAgentOf: (acc, sid) => openMainAgent(office.list(), acc, sid) })])
  : undefined;
if (history && codex) history.add(new CodexHistory({ accounts: () => accounts.entriesOf('codex'), openAgentOf: (acc, sid) => openMainAgent(office.list(), acc, sid) }));
// Último estado do agente de cada sessão: entregas de quem já saiu do escritório (sem agentId) mantêm nome e avatar.
// shortcut: só em memória, some ao reiniciar o servidor; persistir se isso incomodar.
const seenAgents = new Map<string, AgentInfo>();
office.onChange(() => {
  for (const a of office.list()) if (a.kind === 'main') seenAgents.set(`${a.account}:${a.sessionId}`, a);
});
// Entregas: o fim de cada pedido, lido dos transcripts do histórico (mesma trava do terminal). Os arquivos entregues
// são lidos aqui (Node, ou pasta de conta montada no Docker) ou pelo auxiliar do host.
const deliveries = history
  ? new DeliveryIndex({
      sessions: () => history.list(),
      resolve: (account, sessionId) => {
        const r = history.resolve(account, sessionId);
        return 'path' in r ? r : undefined;
      },
      isBusy: (id) => {
        const st = office.list().find((a) => a.id === id)?.status;
        return st === 'working' || st === 'waiting' || st === 'shell';
      },
      agentName: (id) => office.list().find((a) => a.id === id)?.name,
      lastSeen: (account, sessionId) => {
        const a = seenAgents.get(`${account}:${sessionId}`);
        return a && { name: a.name, appearance: { seed: a.seed, look: a.look, kind: a.kind, ...(a.parts ? { parts: a.parts } : {}) } };
      },
    })
  : undefined;
const deliveryFiles = deliveries
  ? new FileFetcher({
      direct: !config.inDocker,
      mapHostPath: (p) => {
        for (const e of accounts.entries()) {
          const host = e.detected.configDir.replace(/\/+$/, '');
          if (host && p.startsWith(`${host}/`)) return `${e.dir.replace(/\/+$/, '')}${p.slice(host.length)}`;
        }
        return undefined;
      },
    })
  : undefined;
// Linha do tempo do timelapse: grava cada snapshot novo (com throttle) em <dataDir>/timeline.
const timelineDir = join(config.dataDir, TIMELINE_DIR);
const timeline = config.timeline ? new TimelineRecorder({ dir: timelineDir }) : undefined;
if (timeline) hub.onSnapshot((snap) => timeline.ingest(snap));
// Explicação em linguagem de leigo dos pedidos (shared/explain.ts) refinada pelo Claude Code local: opt-in com
// HABBLAUD_EXPLICAR=claude (usa o plano de quem roda o Habblaud; sem o `claude`, fica só a explicação automática).
const explicar = process.env.HABBLAUD_EXPLICAR?.trim().toLowerCase();
let explainRefiner: ((info: PermissionRequestInfo, plain: PlainExplanation) => Promise<string | undefined>) | undefined;
if (explicar === 'claude') {
  const bin = runnableClaudeBin();
  if (bin) {
    explainRefiner = createClaudeRefiner({ claudeBin: bin });
    log.info(tr('Explicação dos pedidos refinada pelo Claude Code local (HABBLAUD_EXPLICAR=claude): usa o seu plano, uma chamada curta por pedido.'));
  } else log.warn(tr('HABBLAUD_EXPLICAR=claude, mas o executável "claude" não foi encontrado: fica só a explicação automática.'));
} else if (explicar && explicar !== '0' && explicar !== 'off' && explicar !== 'false' && explicar !== 'no') {
  log.warn(tr('HABBLAUD_EXPLICAR={0} não é reconhecido (só "claude"): fica só a explicação automática.', [explicar]));
}

// Responder pelo escritório (hook PermissionRequest): age sobre as sessões, então segue a mesma trava.
const permissions = config.terminal
  ? new PermissionRegistry({
      office,
      viewers: () => hub.localSize,
      answerLater: () => !!config.remote?.allow.has('permissions'),
      // Só o Claude Code: a busca da resposta dada no terminal lê o formato do transcript dele.
      transcriptPathOf: (id) => claude.transcriptPathOf(id),
      // Pedidos do hook do Codex: a conta pela pasta CODEX_HOME que ele manda.
      codexAccount: (account, codexHome) => codexAccountOf(accounts.entriesOf('codex'), account, codexHome),
      demoDecide: (id, d) => office.decideDemoPermission(id, d),
      demoDetail: (id) => office.demoPermission(id),
      home: () => config.home,
      refine: explainRefiner,
    })
  : undefined;
late.permissions = permissions;
// Aprovação do codex no terminal pelo escritório (canal paralelo, sources/codex/appserver/service.ts): junta-se ao daemon
// do app-server que o TUI já subiu em cada conta Codex (nunca o inicia). Mesma trava do terminal, fora do Docker e
// HABBLAUD_CODEX_APPSERVER=0 desliga (config.codexAppServer). O binário é procurado aqui, à parte do das mensagens (que só
// é procurado com elas ligadas).
const codexAppServerBin = codex && config.codexAppServer ? findCodexBin(process.env) : undefined;
const codexAppServer =
  permissions && codex && config.codexAppServer
    ? new CodexAppServerService({
        accounts: () => accounts.entriesOf('codex').map((e) => ({ id: e.id, home: e.detected.configDir })),
        registry: permissions,
        codexBin: codexAppServerBin,
        version: config.version,
      })
    : undefined;
late.codexAppServer = codexAppServer;
permissions?.setParallelSink(codexAppServer);
// Mensagens pelo escritório (plugin habblaud-mensagens): entram na sessão como se você as tivesse digitado, então
// seguem a mesma trava (e HABBLAUD_MENSAGENS=0 desliga só elas). Ao Codex vão por `codex queue` (messages/codex.ts):
// fora do Docker o próprio servidor roda o comando (HABBLAUD_CODEX_BIN ou `codex` do PATH); no Docker, o auxiliar do
// host (npm run codex:bridge).
const codexBin = config.messages && !config.inDocker ? findCodexBin(process.env) : undefined;
// Terminal interativo e Novo agente: os dois rodam o Claude Code neste computador, então pedem a mesma liberação,
// HABBLAUD_PTY=1 (aceita os mesmos valores do HABBLAUD_TERMINAL).
const ptyFlag = process.env.HABBLAUD_PTY?.trim();
const ptyOptIn = isTruthy(ptyFlag);
// Novo agente pelo escritório (sessão do Claude Code em segundo plano, ou a tela do app do Claude preenchida): a
// liberação acima mais a trava das mensagens. No Docker, quem roda é o auxiliar do host (npm run codex:bridge).
const spawnOn = config.messages && ptyOptIn;
const attachments = spawnOn ? new AttachmentStore() : undefined;
const spawnBin = config.inDocker ? undefined : runnableClaudeBin(process.env);
const spawn = spawnOn
  ? new SpawnService(config.inDocker ? { attachments } : { opener: createOpener(), cli: spawnBin ? createCliRunner(spawnBin) : undefined, attachments })
  : undefined;
// Ditado: no Docker quem transcreve é o auxiliar do host; no Node, o servidor, se achar o Whisper local.
const whisper = config.messages && !config.inDocker ? findWhisper() : undefined;
const dictation = config.messages
  ? new DictationService(whisper && !('missing' in whisper) ? { transcriber: createWhisperTranscriber(whisper) } : {})
  : undefined;
// Anexos das mensagens (imagens e arquivos colados ou arrastados na caixa): gravados no computador da sessão, em
// ~/.habblaud/attachments/, e a mensagem leva os caminhos. No Node o servidor grava; no Docker, o auxiliar do host.
const messageFiles = config.messages && (!config.inDocker || deliveryFiles) ? new AttachmentStore() : undefined;
const messages = config.messages
  ? new MessageRegistry({
      office,
      attachments: messageFiles
        ? {
            store: messageFiles,
            write: config.inDocker
              ? (id, files) => deliveryFiles!.write(id, files)
              : async (id, files) => {
                  const root = attachmentsRoot();
                  pruneAttachments(root);
                  return writeAttachments(root, id, files);
                },
          }
        : undefined,
      demoAgent: (id) => office.demoAgent(id),
      demoDeliver: (id, text) => office.deliverDemoMessage(id, text),
      codex: {
        run: codexBin ? createCodexQueueRunner(codexBin) : undefined,
        homeOf: (account) => accounts.entriesOf('codex').find((e) => e.id === account)?.detected.configDir,
      },
    })
  : undefined;
late.messages = messages;

// Terminal interativo (abrir/assumir sessões e encerrar agentes): opt-in com HABBLAUD_PTY=1, só com bind local, fora
// do Docker, com node-pty e o executável do claude no PATH.
const claudeBinSetting = process.env.HABBLAUD_CLAUDE_BIN?.trim();
const claudeBin = claudeBinFrom();
let spawnPty: SpawnPty | null = null;
let ptyScreen: ScreenFactory | undefined;
let ptyOff: string | undefined;
if (!ptyOptIn) ptyOff = ptyFlag ? tr('desligado por HABBLAUD_PTY={0}', [ptyFlag]) : tr('desligado (ligue com HABBLAUD_PTY=1)');
else if (config.inDocker) ptyOff = tr('indisponível no Docker (rode com npm start)');
else if (!config.terminal) ptyOff = tr('mesma trava do terminal ({0})', [terminalOffReason(process.env, config.host, config.inDocker)]);
else if (!claudeBin) ptyOff = claudeBinSetting ? tr('HABBLAUD_CLAUDE_BIN não encontrado no PATH ({0})', [claudeBinSetting]) : tr('executável "claude" não encontrado no PATH (defina HABBLAUD_CLAUDE_BIN)');
else if (!isExecutableFile(claudeBin)) ptyOff = tr('o executável do Claude Code não roda: {0} (confira o HABBLAUD_CLAUDE_BIN)', [claudeBin]);
else {
  const loaded = await loadPty();
  spawnPty = loaded.spawn;
  ptyOff = loaded.reason;
  if (spawnPty) {
    const screen = await loadHeadlessScreen();
    ptyScreen = screen.create ?? undefined;
    if (screen.reason) log.warn(tr('Terminal interativo sem a tela completa ({0}): ao reconectar, modos como a colagem entre colchetes podem se perder.', [screen.reason]));
  }
}
const ptys = spawnPty
  ? new PtyManager({
      spawn: spawnPty,
      claudeBin: claudeBin ?? 'claude',
      accounts: () => accounts.entries().map((a) => ({ id: a.id, dir: a.dir, isDefault: isDefaultDir(a.dir, config.home) })),
      agent: (id) => {
        const a = office.get(id);
        return a && { id: a.id, kind: a.kind, account: a.account, sessionId: a.sessionId, cwd: office.roomPath(a.roomId) };
      },
      onChange: () => office.markDirty(),
      createScreen: ptyScreen,
    })
  : undefined;
late.ptys = ptys;
late.ptyOff = ptyOff;

if (config.demo) office.setDemo(true);
// As fontes síncronas (a do Claude Code) terminam o boot aqui, antes de o hub começar a transmitir.
void agents.start();
accounts.start();
hub.start();
// Porta do modo equipe: a única entrada de rede do servidor central (server/team/http.ts).
let teamListener: http.Server | undefined;
let teamHttp: TeamHttp | undefined;
if (team) {
  const acl = new AclFile(team.aclFile, (m) => log.warn(m));
  const serveTeamStatic = createStaticHandler(join(config.rootDir, 'dist', 'client'));
  // Ações sobre os agentes do Paperclip (specs/002-acoes-equipe/): só com a chave de ações configurada.
  const paperclipUrl = team.paperclip?.url ?? '';
  // A chave de cada pessoa é lida na hora: apagar o arquivo revoga.
  const keyOf = (keyFile: string): string | undefined => {
    try {
      return readFileSync(keyFile, 'utf8').trim() || undefined;
    } catch {
      return undefined;
    }
  };
  const audit = createAudit(config.dataDir, (m) => log.warn(m));
  const inbox =
    team.actions && team.paperclip && paperclip
      ? new TeamInbox({
          source: paperclip,
          paperclip: (keyFile) => {
            const token = keyOf(keyFile);
            // `key`: impressão da chave, para conferir que ela não mudou entre a validação e uma escrita.
            return token ? { call: createPaperclipCall(paperclipUrl, token), files: createPaperclipFiles(paperclipUrl, token), key: createHash('sha256').update(token).digest('hex') } : undefined;
          },
          acl,
          audit,
          origin: team.actions.origin,
          publicUrl: team.actions.publicUrl,
          people: async () => late.people?.everyone() ?? { list: [], failed: 0 },
        })
      : undefined;
  const actions =
    team.actions && team.paperclip && paperclip
      ? new TeamActions({
          source: paperclip,
          paperclip: (keyFile) => {
            const token = keyOf(keyFile);
            return token ? new PaperclipActions(createPaperclipPost(paperclipUrl, token)) : undefined;
          },
          acl,
          audit,
          origin: team.actions.origin,
        })
      : undefined;
  const th = new TeamHttp({
    actions,
    inbox,
    verifier: new AccessVerifier({ teamDomain: team.accessTeam, aud: team.accessAud }),
    acl,
    allowedPeers: team.allowedPeers,
    snapshot: () => hub.current(),
    recentFeed: (n) => office.recentFeed(n),
    detail: (id) => office.detail(id),
    serveStatic: (req, res, url) => serveTeamStatic(req, res, url.pathname),
    warn: (m) => log.warn(m),
  });
  teamHttp = th;
  if (team.actions && team.paperclip) {
    late.people = new TeamPeople({
      acl,
      paperclip: (keyFile) => {
        const token = keyOf(keyFile);
        return token ? { call: createPaperclipCall(paperclipUrl, token), key: createHash('sha256').update(token).digest('hex') } : undefined;
      },
      online: (email) => th.online(email),
    });
  }
  acl.onChange(() => th.reconnect());
  hub.onSnapshot((snap) => th.pushSnapshot(snap));
  hub.onFeed((items) => th.pushFeed(items));
  hub.onNotice((n) => th.pushNotice(n));
  th.start();
  teamListener = http.createServer((req, res) => {
    const url = parseUrl(req);
    th.handle(req, res, url).catch((err) => {
      log.warn(tr('Erro ao responder (equipe) {0} {1}: {2}', [req.method, url.pathname, errMsg(err)]));
      if (!res.headersSent) sendJson(res, 500, { error: tr('erro interno') });
      else res.destroy();
    });
  });
  teamListener.on('error', (err) => {
    log.error(tr('Modo equipe: não deu para escutar na porta {0} ({1}).', [team.port, errMsg(err)]));
    process.exit(1);
  });
  teamListener.listen(team.port, team.host, () => log.info(tr('   Modo equipe: porta {0} ({1}), atrás do Cloudflare Access.', [team.port, team.host])));
}
if (timeline) {
  timeline.start();
  timeline.ingest(hub.current());
}
permissions?.start();
codexAppServer?.start();
messages?.start();
stats.start();
updates.start();
worldUplink?.start();
const ticker = setInterval(() => {
  try {
    office.tick();
  } catch (err) {
    log.warnOnce(`tick:${errMsg(err)}`, tr('Falha no relógio do escritório: {0}', [errMsg(err)]));
  }
}, 250);

const projectSizes = createProjectSizes();
// Notificações push (server/push/): a identidade VAPID vem de HABBLAUD_PUSH_VAPID_PRIVATE ou de
// <dataDir>/push-vapid.json, gerado na primeira vez a 600. HABBLAUD_PUSH=0 devolve undefined: nenhuma rota
// /api/push/* existe e a página não mostra a seção.
// Modo equipe: sem push (o aviso iria a quem assinou, sem passar pela ACL).
const push = team ? undefined : createPushService({ dataDir: config.dataDir, env: process.env, log: (msg) => log.info(msg) });
if (push) {
  // Único tipo do Habblaud: alguém precisa de você. Extensões registram os seus com push.registerType.
  push.registerType({ id: NEEDS_YOU, label: tr('Alguém precisa de você'), enabled: true, ttlS: 600, urgency: 'high' });
  // Os avisos só saem do escritório pelo commit() que o Hub drena, então é no Hub que se escuta (http/sse.ts). O
  // texto do aviso NÃO atravessa: push/notices.ts monta a notificação a partir do nome do agente e de mais nada.
  hub.onNotice((n) => {
    const text = noticePush(n, (id) => office.get(id)?.name);
    // `.catch()` obrigatório: em Node 22 uma promessa rejeitada sem tratamento mata o processo, e um aviso de nível
    // `alert` chega a cada agente que pede resposta.
    if (text) push.notify(NEEDS_YOU, text).catch((err) => log.warn(tr('Falha ao enviar notificação: {0}', [errMsg(err)])));
  });
}

const api = createApiHandler({
  renameRoom: (id, name) => {
    const path = office.roomPath(id);
    if (!path) return undefined;
    roomAliases.set(path, name);
    office.refreshRoomNames();
    return office.roomName(id);
  },
  office,
  hub,
  accounts,
  sources: () => agents.sources(),
  version: config.version,
  inDocker: config.inDocker,
  terminal: config.terminal,
  terminals,
  sessions: history,
  timeline: createTimelineHandler({ dir: timelineDir, recording: !!timeline }),
  permissions: permissions ? createPermissionRoutes(permissions) : undefined,
  messages: messages ? createMessageRoutes(messages, deliveryFiles ? (root) => deliveryFiles.list(root) : undefined, messageFiles) : undefined,
  pty: ptys ? createPtyRoutes(ptys) : undefined,
  spawn,
  attachments,
  dictation,
  deliveries,
  files: deliveryFiles,
  spawnFolders: async () => {
    const snap = hub.current();
    const last = new Map<string, number>();
    for (const a of snap.agents) last.set(a.roomId, Math.max(last.get(a.roomId) ?? 0, a.lastEventAt ?? 0));
    const rooms = snap.rooms.filter((r) => !isDemoId(r.id)).map((r) => ({ path: r.path, lastAt: last.get(r.id) ?? 0 }));
    return recentFolders(history ? await history.list().catch(() => []) : [], rooms);
  },
  codexLive,
  projects: () => {
    const snap = hub.current();
    return projectSizes(groupProjects({ rooms: snap.rooms.filter((r) => !isDemoId(r.id)), agents: [] }).map((g) => g.root));
  },
  externalLive: external,
  codexHookKey,
  stats,
  updates,
  remote: config.remote ? { is: isRemoteRequest, allows: (f) => config.remote!.allow.has(f) } : undefined,
  push: push ? createPushRoutes(push) : undefined,
  world: world ? createWorldRoutes(world, worldViewer, worldSocial) : undefined,
});

const server = http.createServer();
let closeVite: (() => Promise<void>) | undefined;

function parseUrl(req: http.IncomingMessage): URL {
  try {
    return new URL(req.url ?? '/', 'http://localhost');
  } catch {
    return new URL('/', 'http://localhost');
  }
}

/** Quem atende o que não é /api: o Vite (dev) ou os arquivos de dist/client (produção). */
let fallback: (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => void;
if (config.dev) {
  // Import dinâmico: o bundle de produção nunca carrega o Vite.
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: join(config.rootDir, 'vite.config.ts'),
    server: { middlewareMode: true, ws: { server } },
    appType: 'spa',
  });
  closeVite = () => vite.close();
  fallback = (req, res) => vite.middlewares(req, res);
} else {
  const serveStatic = createStaticHandler(join(config.rootDir, 'dist', 'client'));
  fallback = (req, res, url) => serveStatic(req, res, url.pathname);
}

// Marca customizada (<pasta de dados>/brand/) vem antes do cliente padrão, no dev, na produção e na porta remota.
const brand = createBrandHandler(config.dataDir);

// Host/Origin/Content-Type: barra DNS rebinding e CSRF antes de qualquer rota (inclusive o Vite).
const guard = createRequestGuard({ allowedHosts: config.allowedHosts, looseLoopbackOrigin: config.dev });

server.on('request', (req, res) => {
  const url = parseUrl(req);
  try {
    if (guard(req, res)) return;
    if (!api(req, res, url) && !brand(req, res, url.pathname)) fallback(req, res, url);
  } catch (err) {
    log.warn(tr('Erro ao responder {0} {1}: {2}', [req.method, url.pathname, errMsg(err)]));
    if (!res.headersSent) sendJson(res, 500, { error: tr('erro interno') });
    else res.destroy();
  }
});

server.on('error', (err: NodeJS.ErrnoException) => {
  if (err.code === 'EADDRINUSE') log.error(tr('A porta {0} já está em uso (defina HABBLAUD_PORT para usar outra).', [config.port]));
  else log.error(tr('Erro no servidor HTTP: {0}', [errMsg(err)]));
  process.exit(1);
});

/**
 * Porta remota (celular na rede local): o mesmo app, mas toda requisição passa pelo login (http/remote.ts) antes da
 * API. A porta principal segue só local; quem separa as duas é a porta em que a conexão chegou.
 */
let remoteListener: RemoteListener | undefined;
if (config.remote) {
  const remote = config.remote;
  const gate = createRemoteGate({
    config: remote,
    sessions: new RemoteSessions(loadSecret(join(config.dataDir, 'remote-secret')), remote, Date.now, join(config.dataDir, 'remote-revoked.json')),
    secure: !!remote.tls,
    trustProxy: remote.trustProxy,
    caFile: remote.tls?.caFile,
  });
  remoteListener = startRemoteListener(
    remote,
    (req, res) => {
      const url = parseUrl(req);
      try {
        if (guard(req, res)) return;
        if (gate(req, res, url)) return;
        if (!api(req, res, url) && !brand(req, res, url.pathname)) fallback(req, res, url);
      } catch (err) {
        log.warn(tr('Erro ao responder (remoto) {0} {1}: {2}', [req.method, url.pathname, errMsg(err)]));
        if (!res.headersSent) sendJson(res, 500, { error: tr('erro interno') });
        else res.destroy();
      }
    },
    log,
    config.allowedHosts,
  );
  remoteListener.server.once('listening', () => {
    const allow = [...remote.allow].join(', ') || tr('só ver');
    const where = config.inDocker ? tr('publicada pelo HABBLAUD_REMOTE_BIND') : remote.host;
    const scheme = remote.tls ? 'HTTPS' : tr('HTTP SEM criptografia (HABBLAUD_REMOTE_INSECURE_HTTP)');
    log.info(tr('   Acesso remoto: ligado na porta {0} ({1}), {2}, com login; libera: {3}.', [remote.port, where, scheme, allow]));
    if (remote.trustProxy.size) log.info(tr('   Acesso remoto: confia em {0} como proxy (X-Forwarded-For e X-Forwarded-Proto).', [[...remote.trustProxy].join(', ')]));
    for (const bad of remote.trustProxyInvalid) log.warn(tr('   Acesso remoto: HABBLAUD_REMOTE_TRUST_PROXY ignorou "{0}" (não é um endereço IP).', [bad]));
    if (remote.allow.has('spawn') && !spawn) log.warn(tr('   Acesso remoto: "spawn" liberado, mas o Novo agente está desligado (ligue com HABBLAUD_PTY=1).'));
  });
} else if (config.remoteWarning) {
  log.warn(`   ${config.remoteWarning}.`);
}

server.listen(config.port, config.host, () => {
  const host = config.host === '0.0.0.0' || config.host === '::' ? 'localhost' : config.host;
  log.info(tr('🏢 Habblaud {0}{1}{2} em http://{3}:{4}', [config.version, config.dev ? ' (dev)' : '', config.inDocker ? ' (docker)' : '', host, config.port]));
  const list = accounts.entries();
  if (!list.length) log.warn(tr('Nenhuma pasta do Claude Code encontrada (defina HABBLAUD_CLAUDE_DIRS).'));
  for (const dir of codexDirsRefused(process.env, config.home)) {
    log.warn(tr('{0} é uma pasta do Codex, não do Claude Code: fica fora das contas do Claude Code.', [dir]));
  }
  for (const a of list) {
    const src = agents.sources().find((s) => s.label === a.id);
    const usage = accounts.usageView(a.id).status;
    log.info(tr('   Conta {0} ({1}): {2} sessão(ões) aberta(s) · uso: {3} · {4}', [a.detected.short, a.id, src?.sessions ?? 0, usage, a.dir]));
  }
  if (codex) {
    const codexAccounts = codex.accountEntries();
    const open = codex.sources().reduce((n, s) => n + s.sessions, 0);
    log.info(tr('   Codex: {0} conta(s), {1} sessão(ões) aberta(s).', [codexAccounts.length, open]));
    for (const a of codexAccounts) {
      log.info(tr('   Conta {0} do Codex ({1}): uso: {2} · {3}', [a.detected.short, a.id, accounts.usageView(a.id).status, a.detected.configDir]));
    }
    // Sem o binário, o próprio serviço já avisou no start().
    if (!codexAppServer) log.info(tr('   Aprovação do codex no terminal pelo escritório: desligada ({0}).', [codexAppServerOffReason(process.env, config.host, config.inDocker)]));
    else if (codexAppServerBin) log.info(tr('   Aprovação do codex no terminal pelo escritório: pelo daemon do app-server, quando o codex o deixar no ar ({0}).', [codexAppServerBin]));
  } else {
    log.info(tr('   Codex: {0}.', [config.codex ? tr('nenhuma pasta do Codex encontrada (defina HABBLAUD_CODEX_DIRS)') : tr('desligado (HABBLAUD_CODEX=0)')]));
  }
  if (grok) {
    const open = grok.sources().reduce((n, s) => n + s.sessions, 0);
    log.info(tr('   Grok Build: {0} conta(s), {1} sessão(ões) aberta(s).', [grokDirs.length, open]));
  } else {
    log.info(tr('   Grok Build: {0}.', [config.grok ? tr('nenhuma pasta do Grok Build encontrada (defina HABBLAUD_GROK_DIRS)') : tr('desligado (HABBLAUD_GROK=0)')]));
  }
  const oc = config.opencode;
  if (oc) log.info(tr('   OpenCode: ligado em {0} ({1}).', [oc.url, oc.password ? tr('com senha') : tr('sem senha')]));
  else if (config.opencodeWarning) log.warn(`   ${config.opencodeWarning}`);
  log.info(tr('   Agentes externos: {0}.', [external ? tr('aceitos em POST /api/external/events (scripts/agent-event.mjs)') : tr('desligados (HABBLAUD_EXTERNAL=0)')]));
  if (office.isDemo()) log.info(tr('   Modo demonstração ligado (agentes simulados misturados aos reais).'));
  if (config.terminal) log.info(tr('   Terminal: ligado (acesso só local).'));
  else log.info(tr('   Terminal: desligado ({0}).', [terminalOffReason(process.env, config.host, config.inDocker)]));
  log.info(ptys ? tr('   Terminal interativo: ligado ({0}).', [claudeBin]) : tr('   Terminal interativo: {0}.', [ptyOff ?? tr('desligado')]));
  log.info(
    !spawn
      ? tr('   Novo agente: desligado ({0}).', [!ptyOptIn ? tr('ligue com HABBLAUD_PTY=1') : tr('mesma trava das mensagens')])
      : config.inDocker
        ? tr('   Novo agente: ligado, pelo auxiliar do host (deixe npm run codex:bridge rodando no computador).')
        : spawnBin
          ? tr('   Novo agente: ligado ({0} --bg; pasta ainda não confiável abre no app do Claude).', [spawnBin])
          : tr('   Novo agente: ligado, só pelo app do Claude (claude não encontrado no PATH).'),
  );
  log.info(timeline ? tr('   Linha do tempo (timelapse): gravando em {0}.', [timelineDir]) : tr('   Linha do tempo (timelapse): gravação desligada (HABBLAUD_TIMELINE).'));
  log.info(tr('   Responder pelo escritório: {0}.', [config.terminal ? tr('ligado (precisa do mod: npm run mod:install; ou do hook antigo: npm run hooks:install)') : tr('desligado (mesma trava do terminal)')]));
  log.info(
    config.messages
      ? tr('   Mensagens pelo escritório: ligadas (precisa do plugin habblaud-mensagens: npm run mod:install).')
      : tr('   Mensagens pelo escritório: desligadas ({0}).', [messagesOffReason(process.env, config.host, config.inDocker)]),
  );
  if (config.messages) {
    log.info(
      codexBin
        ? tr('   Mensagens ao Codex: pelo codex queue ({0}).', [codexBin])
        : config.inDocker
          ? tr('   Mensagens ao Codex: pelo auxiliar do host (deixe npm run codex:bridge rodando no Mac).')
          : tr('   Mensagens ao Codex: sem o binário do Codex (codex no PATH ou HABBLAUD_CODEX_BIN); o auxiliar npm run codex:bridge também serve.'),
    );
  }
  if (config.world.warning) log.warn(`   ${config.world.warning}.`);
  log.info(
    !world
      ? tr('   Habblaud World: escondido (HABBLAUD_WORLD=0).')
      : !config.world.url
        ? tr('   Habblaud World: desligado (HABBLAUD_WORLD_URL recusada).')
        : tr('   Habblaud World: {0}, conta neste computador: {1}{2}.', [
            config.world.defaultUrl ? tr('{0} (padrão)', [config.world.url]) : config.world.url,
            world.state(),
            config.terminal ? '' : tr(' (só leitura: a trava do terminal está desligada)'),
          ]),
  );
  log.info(
    updates.enabled
      ? tr('   Versão nova: verificando as releases de github.com/{0} a cada 6 h.', [config.repo])
      : tr('   Versão nova: verificação desligada ({0}).', [config.repo ? 'HABBLAUD_UPDATE_CHECK' : tr('package.json sem repositório no GitHub')]),
  );
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(tr('Encerrando ({0})…', [signal]));
  clearInterval(ticker);
  stats.stop();
  agents.stop();
  accounts.stop();
  hub.stop();
  terminals?.stop();
  timeline?.stop();
  codexAppServer?.stop();
  permissions?.stop();
  messages?.stop();
  ptys?.stopAll();
  updates.stop();
  worldViewer?.stop();
  worldUplink?.stop();
  world?.stop();
  names.flush();
  void closeVite?.();
  remoteListener?.close();
  teamHttp?.stop();
  teamListener?.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1_500).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
// Ctrl+Break no console do Windows (no macOS e no Linux o Node só ignora o registro).
process.on('SIGBREAK', () => shutdown('SIGBREAK'));
