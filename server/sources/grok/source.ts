// Fonte de agentes do Grok Build (CLI `grok`, AgentSource 'grok'). Cada sessão listada em
// `<GROK_HOME>/active_sessions.json` cujo processo ainda existe vira um personagem na sala do cwd. O que ele está
// fazendo sai do fim de `updates.jsonl` (ferramenta em andamento, fim de turno); título, modelo e branch saem de
// `summary.json`; tokens e custo, de `usage.json`. Subagentes (`session_kind` subagent / subagent_fork) entram sob
// o principal quando ele também está aberto.
//
// O grok não grava "esperando você" em disco (o aviso de permissão não é persistido): sem isso, a mão levantada não
// aparece. O escritório acompanha o que os arquivos já contêm, relidos a cada ciclo. Nada é escrito na pasta do grok
// e nenhum arquivo de credencial é aberto.
//
// Fora daqui: o editor (Agents Window) guarda o chat no mesmo SQLite das credenciais; a CLI antiga (`cursor-agent`)
// guarda um banco opaco por conversa; cloud agents rodam em outra máquina. Nenhum dos três entra por esta fonte.
import { join } from 'node:path';
import { tr } from '../../../shared/i18n';
import type { AgentStats, SourceInfo } from '../../../shared/types';
import type { DetectedAccount } from '../../accounts/detect';
import type { AccountsService } from '../../accounts/service';
import { errMsg, log } from '../../log';
import type { Office } from '../../model/office';
import type { AgentSource } from '../source';
import { detectGrokAccounts, discoverGrokDirs } from './accounts';
import { findSessionDir, SESSION_ID_RE } from './paths';
import {
  foldEffects,
  parseUpdateLine,
  readActiveSessions,
  readNewLines,
  readSignals,
  readSummary,
  readUsage,
  type ActiveSession,
  type GrokSummary,
  type UpdateEffect,
} from './read';

/** Sessão que sumiu do registro (ou cujo processo morreu) por este tempo: encerrada. */
export const GONE_MS = 5_000;
/** Intervalo da varredura. */
export const POLL_MS = 1_000;

const MAIN_ROLE = tr('Agente principal (Grok Build)');
const SUB_ROLE = tr('Subagente (Grok Build)');
const SUB_KINDS = new Set(['subagent', 'subagent_fork']);

export interface GrokSourceOptions {
  accounts: AccountsService;
  office: Office;
  dirs?: readonly string[];
  env?: NodeJS.ProcessEnv;
  home?: string;
  now?: () => number;
  /** Processo vivo? Os testes injetam; sem isto, vale o PID desta máquina. */
  isAlive?: (pid: number) => boolean;
  pollMs?: number;
}

interface Track {
  key: string;
  accountId: string;
  sessionId: string;
  pid: number;
  cwd: string;
  sub: boolean;
  parentKey?: string;
  offset: number;
  missingSince?: number;
  inOffice: boolean;
}

interface Account {
  id: string;
  dir: string;
  /** Última lista boa de active_sessions (um arquivo rasgado não apaga o escritório). */
  active: ActiveSession[];
  broken: boolean;
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function effectsOf(lines: readonly string[], now: number): UpdateEffect[] {
  const out: UpdateEffect[] = [];
  for (const line of lines) {
    const effect = parseUpdateLine(line, now);
    if (effect) out.push(effect);
  }
  return out;
}

export class GrokSource implements AgentSource {
  readonly provider = 'grok' as const;
  private readonly now: () => number;
  private readonly isAlive: (pid: number) => boolean;
  private readonly pollMs: number;
  private accs: Account[] = [];
  private detected: DetectedAccount[] = [];
  private tracks = new Map<string, Track>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(private readonly opts: GrokSourceOptions) {
    this.now = opts.now ?? Date.now;
    this.isAlive = opts.isAlive ?? pidAlive;
    this.pollMs = opts.pollMs ?? POLL_MS;
    const env = opts.env ?? process.env;
    const home = opts.home ?? env.HOME ?? '';
    const dirs = opts.dirs ?? discoverGrokDirs(env, home);
    const taken = opts.accounts.allEntries();
    this.detected = detectGrokAccounts([...dirs], {
      env,
      home,
      taken: { shorts: taken.map((e) => e.detected.short), colors: taken.map((e) => e.detected.color) },
    });
    this.register(dirs);
  }

  private register(dirs: readonly string[]): void {
    const entries = this.opts.accounts.setProviderAccounts(
      'grok',
      dirs.map((dir, i) => ({ dir, detected: this.detected[i] })),
    );
    this.accs = entries.map((e) => ({ id: e.id, dir: e.dir, active: [], broken: false }));
  }

  start(): void {
    this.stopped = false;
    this.opts.office.beginBoot();
    try {
      this.poll();
    } finally {
      this.opts.office.endBoot();
    }
    this.timer = setInterval(() => this.safePoll(), this.pollMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private safePoll(): void {
    if (this.stopped) return;
    try {
      this.poll();
    } catch (err) {
      log.warn(tr('Grok Build: falha na varredura ({0}).', [errMsg(err)]));
    }
  }

  /** Um ciclo: quem está aberto, o que cada um faz, quem saiu. Público para os testes. */
  poll(): void {
    const now = this.now();
    const live = new Set<string>();
    for (const acc of this.accs) {
      const read = readActiveSessions(acc.dir);
      if (read === undefined) {
        if (!acc.broken) log.warn(tr('Grok Build: active_sessions.json de {0} ilegível; mantendo as sessões já vistas.', [acc.id]));
        acc.broken = true;
      } else {
        acc.broken = false;
        acc.active = read;
      }
      const present: Array<{ session: ActiveSession; summary?: GrokSummary; dir?: string }> = [];
      for (const session of acc.active) {
        if (!SESSION_ID_RE.test(session.sessionId) || !this.isAlive(session.pid)) continue;
        const dir = findSessionDir(acc.dir, session.sessionId, session.cwd);
        const summary = dir ? readSummary(dir) : undefined;
        present.push({ session, summary, dir });
      }
      // Principais primeiro, para o subagente achar o pai no mesmo ciclo.
      present.sort((a, b) => Number(this.isSub(a.summary)) - Number(this.isSub(b.summary)));
      for (const item of present) {
        const key = this.sync(acc, item.session, item.summary, item.dir, now);
        if (key) live.add(key);
      }
    }
    for (const [key, track] of this.tracks) {
      if (live.has(key)) {
        delete track.missingSince;
        continue;
      }
      track.missingSince ??= now;
      if (now - track.missingSince < GONE_MS) continue;
      if (track.inOffice) {
        if (track.sub) this.opts.office.completeSub(key);
        else this.opts.office.closeMain(key);
      }
      this.tracks.delete(key);
    }
  }

  private isSub(summary: GrokSummary | undefined): boolean {
    return !!summary?.sessionKind && SUB_KINDS.has(summary.sessionKind);
  }

  private sync(acc: Account, session: ActiveSession, summary: GrokSummary | undefined, dir: string | undefined, now: number): string | undefined {
    const key = `${acc.id}:${session.sessionId}`;
    const cwd = summary?.cwd || session.cwd;
    if (!cwd) return undefined;
    const sub = this.isSub(summary);
    const parentKey = sub && summary?.parentSessionId ? `${acc.id}:${summary.parentSessionId}` : undefined;
    let track = this.tracks.get(key);
    if (!track) {
      track = { key, accountId: acc.id, sessionId: session.sessionId, pid: session.pid, cwd, sub, parentKey, offset: 0, inOffice: false };
      this.tracks.set(key, track);
    }
    track.pid = session.pid;
    track.cwd = cwd;
    track.sub = sub;
    track.parentKey = parentKey;
    const updates = dir ? join(dir, 'updates.jsonl') : undefined;
    // O estado sai do fim do arquivo (um turno longo não cabe inteiro). A atividade nova sai só do que cresceu.
    const tail = updates ? readNewLines(updates, 0) : undefined;
    const fresh = updates && track.inOffice ? readNewLines(updates, track.offset) : undefined;
    const tailEffects = tail ? effectsOf(tail.lines, now) : [];
    const freshEffects = fresh ? effectsOf(fresh.lines, now) : [];
    const fold = foldEffects(tailEffects);
    if (tail) track.offset = tail.offset;
    const known = tailEffects.length > 0;

    if (!track.inOffice) {
      const started = summary?.createdAt ?? session.openedAt ?? now;
      const working = known && fold.status === 'working';
      if (sub && parentKey && this.opts.office.has(parentKey)) {
        track.inOffice = this.opts.office.addSub({
          id: key,
          parentId: parentKey,
          sessionId: session.sessionId,
          role: summary?.agentName || SUB_ROLE,
          title: summary?.title,
          background: false,
          startedAt: started,
          idle: !working,
          provider: 'grok',
          account: acc.id,
        });
      }
      if (!track.inOffice) {
        this.opts.office.addMain({
          id: key,
          provider: 'grok',
          account: acc.id,
          sessionId: session.sessionId,
          cwd,
          role: MAIN_ROLE,
          startedAt: started,
          status: working ? 'working' : 'idle',
        });
        track.inOffice = true;
        track.sub = false;
      }
      if (working && fold.activity) {
        this.opts.office.addActivity(key, { id: `${key}#${fold.activity.id}`, at: fold.activity.at, ...fold.activity.desc }, true, { feed: false });
      }
    } else {
      const info = this.opts.office.get(key);
      if (info && info.status !== 'done' && info.status !== 'offline') {
        if (!track.sub) this.opts.office.moveMain(key, cwd);
        this.applyNew(key, freshEffects);
        if (known) this.opts.office.setStatus(key, fold.status);
      }
    }
    if (track.inOffice) this.applyMeta(key, dir, summary, known ? fold.tasks : [], fold.toolCalls);
    return key;
  }

  /** Eventos novos (não o tail do boot): prompt e ferramenta em andamento entram na atividade. */
  private applyNew(key: string, effects: readonly UpdateEffect[]): void {
    for (const e of effects) {
      if (e.type === 'prompt') {
        const desc = foldEffects([e]).activity;
        if (desc) this.opts.office.addActivity(key, { id: `${key}#${desc.id}`, at: desc.at, ...desc.desc }, true);
      } else if (e.type === 'tool' && e.open) {
        this.opts.office.addActivity(key, { id: `${key}#tool:${e.id}`, at: e.at, ...e.desc }, true, { replace: true });
      }
    }
  }

  private applyMeta(key: string, dir: string | undefined, summary: GrokSummary | undefined, tasks: readonly { id: string; title: string; status: 'pending' | 'in_progress' | 'completed' }[], toolCalls: number): void {
    const usage = dir ? readUsage(dir) : undefined;
    const signals = dir ? readSignals(dir) : {};
    const info = this.opts.office.get(key);
    const prev = info?.stats;
    const stats: AgentStats = {
      toolCalls: signals.toolCalls ?? Math.max(toolCalls, prev?.toolCalls ?? 0),
      tokensIn: usage?.tokensIn ?? prev?.tokensIn ?? 0,
      tokensOut: usage?.tokensOut ?? prev?.tokensOut ?? 0,
      subagents: prev?.subagents ?? 0,
    };
    if (usage?.costUSD !== undefined) stats.costUSD = usage.costUSD;
    else if (prev?.costUSD !== undefined) stats.costUSD = prev.costUSD;
    if (signals.linesAdded !== undefined) stats.linesAdded = signals.linesAdded;
    if (signals.linesRemoved !== undefined) stats.linesRemoved = signals.linesRemoved;
    if (signals.compactions !== undefined) stats.compactions = signals.compactions;
    this.opts.office.applyTranscript(key, {
      title: summary?.title,
      tasks: tasks.length ? [...tasks] : (info?.tasks ?? []),
      stats,
      model: summary?.model,
      gitBranch: summary?.branch,
    });
  }

  sources(): SourceInfo[] {
    return this.accs.map((acc) => {
      let sessions = 0;
      for (const t of this.tracks.values()) if (t.accountId === acc.id && t.inOffice && !t.sub && t.missingSince === undefined) sessions++;
      const info: SourceInfo = { label: acc.id, provider: 'grok', path: acc.dir, sessions, ok: !acc.broken };
      if (acc.broken) info.error = tr('active_sessions.json ilegível');
      return info;
    });
  }

  transcriptPathOf(): undefined {
    // updates.jsonl não é o transcript do Claude Code: o terminal dele não sabe ler. A atividade já está no personagem.
    return undefined;
  }
}
