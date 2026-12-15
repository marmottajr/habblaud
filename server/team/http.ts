// Porta do modo equipe: a única entrada de rede do servidor central (specs/001-modo-central-equipe/contracts/
// central-http.md). Ordem de toda requisição, antes de qualquer handler do upstream:
//   1. conexão de um IP liberado (o cloudflared) — senão 403;
//   2. só GET, ou POST numa rota de ação quando as ações estão ligadas — senão 405 (HEAD e OPTIONS inclusive);
//   3. JWT do Cloudflare Access válido — senão 401 sem dado;
//   4. email com regra na ACL — senão 403 com a página "acesso não liberado";
//   5. rota na lista fixa — senão 404.
// As rotas da API são respondidas aqui, com o filtro por usuário (team/filter.ts); o que não é /api vai para os
// arquivos do cliente (sem dado nenhum).
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AgentDetail, FeedItem, Notice, OfficeSnapshot } from '../../shared/types';
import { tr } from '../../shared/i18n';
import type { AccessVerifier } from './access-jwt';
import { actionRoute, type TeamActions } from './actions';
import { inboxRoute, teamRoute, type TeamInbox } from './inbox';
import { fileHeaders } from './inbox-files';
import { allows, type AccountSet, type AclFile } from './acl';
import { filterAgent, filterFeed, filterNotice, filterSnapshot, type Extras } from './filter';
import { frame } from '../http/sse';
import { normalizeIp } from '../http/remote';

const STREAM_MAX_MS = 60 * 60_000;
const RECHECK_MS = 5_000;
const MAX_BUFFERED = 8 * 1024 * 1024;
const PRESENCE_MS = 120_000;

export interface TeamHttpDeps {
  verifier: Pick<AccessVerifier, 'verify'>;
  acl: Pick<AclFile, 'accountsOf'> & Partial<Pick<AclFile, 'isAdmin'>>;
  /** IPs de onde a porta aceita conexão (o cloudflared). Vazio = nenhum. */
  allowedPeers: ReadonlySet<string>;
  snapshot: () => OfficeSnapshot;
  recentFeed: (n: number) => FeedItem[];
  detail: (id: string) => AgentDetail | undefined;
  /** O que não é /api: arquivos do cliente. */
  serveStatic: (req: IncomingMessage, res: ServerResponse, url: URL) => void;
  warn: (msg: string) => void;
  now?: () => number;
  /** Ausente = modo equipe só de leitura. */
  actions?: TeamActions;
  /** Pendências de cada pessoa (specs/003-pendencias/). */
  inbox?: TeamInbox;
}

interface Client {
  res: ServerResponse;
  email: string;
  set: AccountSet;
  /** Fim da transmissão (epoch ms): o `exp` do token ou 1 h, o que vier antes. */
  until: number;
  visible: Set<string>;
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(data);
}

function sendPage(res: ServerResponse, status: number, text: string): void {
  const esc = text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const html = `<!doctype html><meta charset="utf-8"><title>Habblaud</title><p style="font:16px system-ui;margin:3em">${esc}</p>`;
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(html);
}

export class TeamHttp {
  private clients = new Set<Client>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: TeamHttpDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Liga a revisão periódica das transmissões (prazo e ACL). */
  start(): void {
    this.timer = setInterval(() => this.recheck(), RECHECK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const c of this.clients) c.res.end();
    this.clients.clear();
  }

  get size(): number {
    return this.clients.size;
  }

  /** Última vez que o email esteve com o escritório aberto (agora, se está). */
  private lastSeen = new Map<string, number>();

  /**
   * Está com o escritório aberto? Uma reconexão (troca de token, rede) não tira ninguém da sala: vale até 2 min depois
   * da última transmissão.
   */
  online(email: string): boolean {
    const key = email.trim().toLowerCase();
    for (const c of this.clients) if (c.email.trim().toLowerCase() === key) return true;
    return this.now() - (this.lastSeen.get(key) ?? -Infinity) < PRESENCE_MS;
  }

  private gone(c: Client): void {
    this.lastSeen.set(c.email.trim().toLowerCase(), this.now());
  }

  /** A ACL mudou: a página reconecta e relê o que pode fazer. */
  reconnect(): void {
    for (const c of this.clients) this.drop(c);
  }

  /** Revalida cada transmissão: fecha as vencidas e as de quem perdeu o acesso; aplica mudanças de ACL. */
  recheck(): void {
    for (const c of this.clients) if (this.live(c)) this.write(c, ': ping\n\n');
  }

  /** O cliente ainda pode receber? Relê a ACL (recarga barata, no máximo 1 por segundo) e o prazo do token. */
  private live(c: Client): boolean {
    const set = this.deps.acl.accountsOf(c.email);
    if (!set || this.now() >= c.until) {
      this.drop(c);
      return false;
    }
    c.set = set;
    return true;
  }

  /** Snapshot novo do escritório (Hub.onSnapshot): cada cliente recebe o seu recorte. */
  pushSnapshot(snap: OfficeSnapshot): void {
    for (const c of this.clients) {
      if (!this.live(c)) continue;
      const mine = filterSnapshot(snap, c.set, this.extras(c.email));
      c.visible = new Set(mine.agents.map((a) => a.id));
      this.write(c, frame('snapshot', mine));
    }
  }

  pushFeed(items: readonly FeedItem[]): void {
    for (const c of this.clients) {
      if (!this.live(c)) continue;
      const mine = filterFeed(items, c.set);
      if (mine.length) this.write(c, frame('feed', mine));
    }
  }

  pushNotice(n: Notice): void {
    for (const c of this.clients) {
      if (!this.live(c)) continue;
      const mine = filterNotice(n, c.visible);
      if (mine) this.write(c, frame('notice', mine));
    }
  }

  /** O que o papel do usuário devolve ao recorte; sem ações, nada. */
  private extras(email: string): Extras | undefined {
    const actions = this.deps.actions;
    if (!actions) return undefined;
    return {
      decorate: (original, mine) => actions.decorate(original, mine, email),
      messages: actions.canAct(email),
    };
  }

  private drop(c: Client): void {
    this.gone(c);
    this.clients.delete(c);
    c.res.end();
  }

  private write(c: Client, chunk: string): void {
    if (c.res.destroyed || c.res.writableEnded) {
      this.clients.delete(c);
      return;
    }
    if (c.res.writableLength > MAX_BUFFERED) {
      this.clients.delete(c);
      c.res.destroy();
      return;
    }
    c.res.write(chunk);
  }

  /** Atende uma requisição da porta do modo equipe. */
  async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const peer = normalizeIp(req.socket.remoteAddress);
    if (!peer || !this.deps.allowedPeers.has(peer)) {
      req.resume();
      return send(res, 403, { error: tr('origem recusada') });
    }
    const path = url.pathname;
    // "Sair" da página (o da porta remota): POST /api/remote/logout e depois /login. Aqui não há sessão própria para
    // encerrar; /login manda ao logout do Cloudflare Access. Nenhum dos dois devolve dado.
    if (req.method === 'POST' && path === '/api/remote/logout') {
      req.resume();
      return send(res, 200, { ok: true });
    }
    if (req.method === 'GET' && path === '/login') {
      res.writeHead(302, { Location: '/cdn-cgi/access/logout', 'Cache-Control': 'no-store' });
      return void res.end();
    }
    const action = req.method === 'POST' && this.deps.actions ? actionRoute(path) : undefined;
    const inbox = this.deps.inbox ? inboxRoute(path) : undefined;
    const team = this.deps.inbox ? teamRoute(path) : undefined;
    if (req.method !== 'GET' && !action && !(req.method === 'POST' && (inbox?.verb || team?.ref))) {
      req.resume();
      return send(res, 405, { error: tr('método não permitido') }, { Allow: 'GET' });
    }
    const isApi = path === '/api' || path.startsWith('/api/');
    const v = await this.deps.verifier.verify(req.headers['cf-access-jwt-assertion']);
    if (!v.ok) {
      this.deps.warn(tr('Modo equipe: acesso recusado ({0}).', [v.reason]));
      return isApi ? send(res, 401, { error: tr('acesso negado') }) : sendPage(res, 401, tr('Acesso negado.'));
    }
    const { email, exp } = v.identity;
    const set = this.deps.acl.accountsOf(email);
    if (!set) {
      this.deps.warn(tr('Modo equipe: {0} sem acesso liberado.', [email]));
      return isApi ? send(res, 403, { error: tr('acesso não liberado') }) : sendPage(res, 403, tr('Seu acesso a este escritório ainda não foi liberado.'));
    }
    if (!isApi) return this.deps.serveStatic(req, res, url);
    if (action) {
      const reply = await this.deps.actions!.handle(req, action, email);
      return send(res, reply.status, reply.body);
    }

    if (inbox?.file && req.method === 'GET') {
      const reply = await this.deps.inbox!.file(email, inbox.ref!, inbox.file);
      if (!reply.file) return send(res, reply.status, reply.body);
      res.writeHead(200, fileHeaders(reply.file.name, reply.file.type, reply.file.bytes, url.searchParams.has('download')));
      return void res.end(reply.file.bytes);
    }

    if (inbox) {
      // Só da própria pessoa: nunca no snapshot nem na transmissão.
      const reply =
        req.method === 'POST' && inbox.verb
          ? await this.deps.inbox!.act(req, inbox.ref!, inbox.verb, email)
          : inbox.verb
            ? { status: 405, body: { error: tr('método não permitido') } }
            : inbox.ref
              ? await this.deps.inbox!.detail(email, inbox.ref)
              : await this.deps.inbox!.list(email, (['recent', 'team'] as const).find((v) => v === url.searchParams.get('view')) ?? 'mine');
      return send(res, reply.status, reply.body);
    }

    if (team) {
      // Como as pendências: só da própria pessoa, com a chave dela.
      const t = this.deps.inbox!;
      const reply = team.run
        ? await t.runLog(email, team.run, url.searchParams.get('run'), Number(url.searchParams.get('offset') ?? 0))
        : team.ref
          ? req.method === 'POST'
            ? await t.runRoutine(req, team.ref, email)
            : { status: 405, body: { error: tr('método não permitido') } }
          : await t.agenda(email);
      return send(res, reply.status, reply.body);
    }

    const snapshot = () => {
      const snap = this.deps.snapshot();
      return filterSnapshot(snap, set, this.extras(email));
    };
    if (path === '/api/snapshot') return send(res, 200, snapshot());
    if (path === '/api/access') {
      // remote: true mostra o "Sair" (vai ao logout do Access) e esconde o modo demonstração.
      const can = !!this.extras(email)?.messages;
      return send(res, 200, { remote: true, local: false, permissions: can, messages: can, terminal: false, spawn: false, world: false, inbox: !!this.deps.inbox, teamView: !!this.deps.inbox && !!this.deps.acl.isAdmin?.(email), team: true });
    }
    if (path === '/api/health') return send(res, 200, { ok: true });
    if (path === '/api/stream') return this.attach(req, res, email, set, exp);
    if (path.startsWith('/api/agents/')) {
      let id: string;
      try {
        id = decodeURIComponent(path.slice('/api/agents/'.length));
      } catch {
        return send(res, 404, { error: tr('agente não encontrado') });
      }
      const d = this.deps.detail(id);
      if (!d || !allows(set, d.agent.account)) return send(res, 404, { error: tr('agente não encontrado') });
      const mine = filterAgent(d.agent);
      return send(res, 200, { agent: this.deps.actions?.decorate(d.agent, mine, email) ?? mine, history: d.history });
    }
    // A caixa de mensagem pede os comandos de barra da sessão: agente do Paperclip não tem.
    if (this.deps.actions && path.startsWith('/api/messages/commands/')) return send(res, 200, { commands: [] });
    return send(res, 404, { error: tr('não encontrado') });
  }

  private attach(req: IncomingMessage, res: ServerResponse, email: string, set: AccountSet, expS: number): void {
    const until = Math.min(expS * 1000, this.now() + STREAM_MAX_MS);
    if (this.now() >= until) return send(res, 401, { error: tr('acesso negado') });
    req.socket.setTimeout(0);
    req.socket.setNoDelay(true);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const full = this.deps.snapshot();
    const snap = filterSnapshot(full, set, this.extras(email));
    const c: Client = { res, email, set, until, visible: new Set(snap.agents.map((a) => a.id)) };
    res.write('retry: 2000\n\n');
    res.write(frame('snapshot', snap));
    res.write(frame('feed', filterFeed(this.deps.recentFeed(50), set)));
    this.clients.add(c);
    const drop = () => (this.gone(c), this.clients.delete(c));
    req.on('close', drop);
    res.on('close', drop);
    res.on('error', drop);
  }
}
