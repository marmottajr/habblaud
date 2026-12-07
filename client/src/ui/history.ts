// Histórico de sessões (popover aberto pelo botão da barra superior): as sessões dos últimos 7 dias de todas as
// contas (GET /api/sessions/recent), agrupadas por dia, com busca por título, projeto ou conta. Clicar abre a
// conversa no terminal (modo "sessão encerrada"); uma sessão ainda aberta abre o terminal ao vivo
// do agente. Só existe com o terminal ligado (acesso local). O agrupamento, a busca e a validação da resposta são
// puros e testados em ui/history.test.ts; a montagem usa só textContent. Sessões do Codex vêm com o selo "Codex" e a
// busca acha "codex".
import { access } from '../net/access';
import type { RecentSession } from '../../../shared/types';
import type { UiComponent, UiContext } from './context';
import { copyText, h, iconButton, setAttr, setHidden, setText, setTitle } from './dom';
import { favorites, sessionKey, splitFavorites } from './favorites';
import { calendarDayDiff, formatClock, formatDateTime, normalizeSearch, plural, shortPath } from './format';
import { ICONS } from './icons';
import { isCodex, isGemini } from './provider';
import { parseRecentSessions } from './recent-sessions';
import { resumeCommand } from './resume';
import { sessionProjectName, TERMINAL_UNAVAILABLE_HINT, type TerminalControl } from './terminal';
import { createAccountChip, updateAccountChip } from './widgets';
import { intlLocale, tr } from '../../../shared/i18n';

export const HISTORY_URL = '/api/sessions/recent';
/** Fechou (clique fora) há tão pouco que o mesmo clique no botão não deve reabrir. */
const REOPEN_GUARD_MS = 250;

const weekdayDateFmt = new Intl.DateTimeFormat(intlLocale(), { weekday: 'short', day: '2-digit', month: 'short' });

// ---------------------------------------------------------------- modelo (puro)


/**
 * Busca no histórico: título, projeto (nome ou caminho), nome/letra da conta e a ferramenta ("codex"), sem diferenciar
 * maiúsculas nem acentos.
 */
export function filterSessions(list: readonly RecentSession[], query: string, accountLabel: (id: string) => string = (id) => id): RecentSession[] {
  const terms = normalizeSearch(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return list.slice();
  return list.filter((s) => {
    const hay = normalizeSearch([s.title ?? '', s.project ?? '', s.projectDir, accountLabel(s.account), isCodex(s) ? 'Codex' : isGemini(s) ? 'Gemini Antigravity' : ''].join(' '));
    return terms.every((t) => hay.includes(t));
  });
}

/** Rótulo do dia: "Hoje", "Ontem" ou "seg., 05 de out.". */
export function dayLabel(at: number, now: number): string {
  const diff = calendarDayDiff(at, now);
  if (diff === 0) return tr('Hoje');
  if (diff === -1) return tr('Ontem');
  const label = weekdayDateFmt.format(at);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export interface SessionDay {
  /** Início do dia (hora local), estável para a lista. */
  key: number;
  label: string;
  sessions: RecentSession[];
}

/** Agrupa por dia da última atividade (hora local), do dia mais recente para o mais antigo. */
export function groupSessionsByDay(list: readonly RecentSession[], now: number): SessionDay[] {
  const days = new Map<number, SessionDay>();
  for (const s of [...list].sort((a, b) => b.lastAt - a.lastAt)) {
    const d = new Date(s.lastAt);
    d.setHours(0, 0, 0, 0);
    const key = d.getTime();
    let day = days.get(key);
    if (!day) {
      day = { key, label: dayLabel(s.lastAt, now), sessions: [] };
      days.set(key, day);
    }
    day.sessions.push(s);
  }
  return [...days.values()].sort((a, b) => b.key - a.key);
}

/** Tamanho do transcript para a dica: "820 KB", "3,4 MB". */
export function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

// ---------------------------------------------------------------- popover

type LoadState = 'idle' | 'loading' | 'ready' | 'error';

export class HistoryPopover implements UiComponent {
  readonly el: HTMLElement;
  /** Botão da barra superior (index.ts o coloca no grupo dos painéis). */
  readonly button: HTMLButtonElement;
  private input: HTMLInputElement;
  private listEl: HTMLElement;
  private stateEl: HTMLElement;
  private stateText: HTMLElement;
  private retryBtn: HTMLButtonElement;
  private footEl: HTMLElement;
  private sessions: RecentSession[] = [];
  private state: LoadState = 'idle';
  private error = '';
  private query = '';
  private request = 0;
  private closedAt = -Infinity;
  /** O que está desenhado na lista (evita refazer o DOM a cada quadro). */
  private drawn = '';

  constructor(
    private ctx: UiContext,
    private terminal: Pick<TerminalControl, 'openSession'>,
  ) {
    // Estrela marcada aqui, na gaveta ou em outra aba: refaz a lista se estiver aberta.
    favorites.subscribe(() => {
      if (this.isOpen) this.renderList();
    });
    this.button = iconButton(ICONS.clock, tr('Histórico de sessões'), () => this.toggle(), 'ui-hist-btn');
    setAttr(this.button, 'aria-haspopup', 'dialog');
    setAttr(this.button, 'aria-expanded', 'false');

    const searchIcon = h('span', { class: 'ui-search__icon', attrs: { 'aria-hidden': 'true' } });
    searchIcon.innerHTML = ICONS.search;
    this.input = h('input', {
      class: 'ui-search__input',
      type: 'search',
      attrs: { placeholder: tr('Buscar por título, projeto ou conta'), 'aria-label': tr('Buscar sessões por título, projeto ou conta'), autocomplete: 'off', spellcheck: 'false' },
    });
    this.input.addEventListener('input', () => {
      this.query = this.input.value;
      this.renderList();
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.items()[0]?.focus();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        this.items()[0]?.click();
      } else if (e.key === 'Escape' && this.input.value) {
        // Primeiro Esc limpa a busca; o seguinte fecha o popover (light dismiss do navegador).
        e.preventDefault();
        e.stopPropagation();
        this.input.value = '';
        this.query = '';
        this.renderList();
      }
    });

    this.stateText = h('span');
    this.retryBtn = h('button', { class: 'ui-link-btn', type: 'button', text: tr('Tentar de novo'), hidden: true, on: { click: () => void this.load() } });
    this.stateEl = h('p', { class: 'ui-hist__state', role: 'status' }, this.stateText, this.retryBtn);
    this.listEl = h('div', { class: 'ui-hist__list', attrs: { 'aria-label': tr('Sessões recentes') } });
    this.listEl.addEventListener('keydown', (e) => this.onListKey(e));
    this.footEl = h('p', { class: 'ui-hist__foot' });

    const close = iconButton(ICONS.close, tr('Fechar histórico'), () => this.hide(), 'ui-icon-btn--sm');
    this.el = h(
      'div',
      { class: 'ui-popover ui-hist', role: 'dialog', tabIndex: -1, attrs: { 'aria-label': tr('Histórico de sessões'), id: 'ui-history', popover: 'auto' } },
      h('div', { class: 'ui-popover__head' }, h('h2', { text: tr('Histórico de sessões') }), close),
      h('p', { class: 'ui-hist__hint', text: tr('Últimos 7 dias, de todas as contas. Clique para ler a conversa no terminal.') }),
      h('label', { class: 'ui-search ui-hist__search' }, searchIcon, this.input),
      this.stateEl,
      this.listEl,
      this.footEl,
    );
    this.el.addEventListener('toggle', () => {
      setAttr(this.button, 'aria-expanded', String(this.isOpen));
      this.button.classList.toggle('is-on', this.isOpen);
      if (!this.isOpen) this.closedAt = performance.now();
      this.ctx.root.classList.toggle('has-popover', this.isOpen);
    });
  }

  get isOpen(): boolean {
    try {
      return this.el.matches(':popover-open');
    } catch {
      return this.el.classList.contains('is-open');
    }
  }

  /** Recurso disponível (terminal ligado: acesso local e servidor real). */
  private get available(): boolean {
    return !!this.ctx.store.snapshot?.meta.terminal && access().terminal && !this.ctx.store.mock;
  }

  toggle(): void {
    if (this.isOpen) return this.hide();
    if (!this.available) {
      this.ctx.announce(`${TERMINAL_UNAVAILABLE_HINT}.`);
      return;
    }
    // O clique que fechou o popover (fora dele, no próprio botão) não o reabre.
    if (performance.now() - this.closedAt < REOPEN_GUARD_MS) return;
    const r = this.button.getBoundingClientRect();
    this.el.style.top = `${Math.round(r.bottom + 8)}px`;
    this.el.style.right = `${Math.max(8, Math.round(innerWidth - r.right - 4))}px`;
    if (typeof this.el.showPopover === 'function') this.el.showPopover();
    else this.el.classList.add('is-open');
    setAttr(this.button, 'aria-expanded', 'true');
    this.button.classList.add('is-on');
    this.ctx.root.classList.add('has-popover');
    this.renderList();
    this.input.focus();
    this.input.select();
    void this.load();
  }

  hide(): void {
    if (typeof this.el.hidePopover === 'function' && this.isOpen) this.el.hidePopover();
    this.el.classList.remove('is-open');
    setAttr(this.button, 'aria-expanded', 'false');
    this.button.classList.remove('is-on');
    this.ctx.root.classList.remove('has-popover');
  }

  render(): void {
    const available = this.available;
    // aria-disabled (e não disabled): o botão continua focável e a dica do porquê aparece no hover.
    setAttr(this.button, 'aria-disabled', available ? null : 'true');
    this.button.classList.toggle('is-disabled', !available);
    setTitle(this.button, available ? tr('Histórico de sessões (últimos 7 dias)') : TERMINAL_UNAVAILABLE_HINT);
    setAttr(this.button, 'aria-label', available ? tr('Histórico de sessões') : tr('Histórico de sessões: {0}', [TERMINAL_UNAVAILABLE_HINT]));
    if (!this.isOpen) return;
    if (!available) return this.hide();
    this.renderList();
  }

  /** Busca a lista no servidor a cada abertura (a anterior continua na tela enquanto isso). */
  private async load(): Promise<void> {
    const id = ++this.request;
    this.error = '';
    this.state = this.sessions.length ? 'ready' : 'loading';
    this.renderList();
    try {
      const res = await fetch(HISTORY_URL, { headers: { Accept: 'application/json' } });
      if (!res.ok) {
        this.error = res.status === 403 ? `${TERMINAL_UNAVAILABLE_HINT}.` : tr('Não foi possível carregar o histórico.');
        throw new Error(String(res.status));
      }
      const sessions = parseRecentSessions(await res.json());
      if (id !== this.request) return;
      this.sessions = sessions;
      this.state = 'ready';
    } catch {
      if (id !== this.request) return;
      if (!this.error) this.error = tr('Não foi possível falar com o servidor.');
      this.state = 'error';
    }
    this.renderList();
  }

  private renderList(): void {
    const now = this.ctx.now();
    const split = splitFavorites(favorites.all(), this.sessions);
    if (this.state === 'ready' && JSON.stringify(split.updated) !== JSON.stringify(favorites.all())) favorites.replace(split.updated);
    const accountLabel = (id: string) => this.accountLabel(id);
    const shownFavs = filterSessions(split.favorites, this.query, accountLabel);
    const shownRest = filterSessions(split.rest, this.query, accountLabel);
    const total = split.favorites.length + split.rest.length;
    const shownCount = shownFavs.length + shownRest.length;
    const days = groupSessionsByDay(shownRest, now);
    const q = this.query.trim();
    const loading = this.state === 'loading' || this.state === 'idle';
    let stateText = '';
    if (this.state === 'error') stateText = this.error || tr('Não foi possível carregar o histórico.');
    else if (loading) stateText = tr('Carregando as sessões…');
    else if (!total) stateText = tr('Nenhuma sessão nos últimos 7 dias.');
    else if (!shownCount) stateText = tr('Nenhuma sessão encontrada para “{0}”.', [q]);
    setText(this.stateText, stateText);
    setHidden(this.stateEl, !stateText);
    setHidden(this.retryBtn, this.state !== 'error');
    setText(this.footEl, total ? (q ? tr('{0} de {1}', [shownCount, plural(total, tr('sessão'), tr('sessões'))]) : plural(total, tr('sessão'), tr('sessões'))) : '');
    setHidden(this.footEl, !total);

    // Refaz o DOM só quando o conteúdo muda (a lista é pequena: no máximo ~150 sessões).
    const sig = JSON.stringify([
      favorites.all().map(sessionKey),
      days.map((d) => [d.key, d.label]),
      [...shownFavs, ...shownRest].map((s) => [s.account, s.sessionId, s.title, s.lastAt, s.open, s.agentId && !!this.ctx.agent(s.agentId), resumeCommand(s, this.ctx.account(s.account)) ?? '']),
    ]);
    if (sig === this.drawn) return;
    const focusedKey = (document.activeElement as HTMLElement | null)?.dataset?.session;
    this.drawn = sig;
    const frag = document.createDocumentFragment();
    if (shownFavs.length) {
      const group = h('section', { class: 'ui-hist__day ui-hist__favs', attrs: { 'aria-label': tr('Favoritas') } }, h('h3', { class: 'ui-hist__day-label', text: tr('Favoritas') }));
      for (const s of shownFavs) group.append(this.row(s, now, true));
      frag.append(group);
    }
    for (const day of days) {
      const group = h('section', { class: 'ui-hist__day', attrs: { 'aria-label': day.label } }, h('h3', { class: 'ui-hist__day-label', text: day.label }));
      for (const s of day.sessions) group.append(this.row(s, now));
      frag.append(group);
    }
    this.listEl.replaceChildren(frag);
    if (focusedKey) this.items().find((b) => b.dataset.session === focusedKey)?.focus();
  }

  /** A linha da sessão: o item, a estrela de favoritar e o botão de copiar o comando de retomada. */
  private row(s: RecentSession, now: number, fav = false): HTMLElement {
    const btn = this.item(s, now, fav);
    const key = sessionKey(s);
    const pinned = favorites.has(key);
    const star = iconButton(pinned ? ICONS.starFilled : ICONS.star, pinned ? tr('Tirar dos favoritos') : tr('Favoritar sessão'), () => {
      favorites.toggle(s);
      this.listEl.querySelector<HTMLElement>(`.ui-hist__fav[data-fav="${CSS.escape(key)}"]`)?.focus();
    }, `ui-hist__fav${pinned ? ' is-on' : ''}`);
    star.dataset.fav = key;
    setAttr(star, 'aria-pressed', String(pinned));
    const command = resumeCommand(s, this.ctx.account(s.account));
    const row = h('div', { class: `ui-hist__row${command ? ' has-copy' : ''}` }, btn, star);
    if (command) row.append(this.copyButton(row, command));
    return row;
  }

  private item(s: RecentSession, now: number, fav = false): HTMLButtonElement {
    const account = this.ctx.account(s.account);
    const chip = createAccountChip('sm');
    updateAccountChip(chip, account, s.account, s.provider);
    const title = s.title?.trim() || tr('Sessão sem título');
    const project = sessionProjectName(s);
    const live = s.open && !!s.agentId && !!this.ctx.agent(s.agentId);
    const codex = isCodex(s);
    const gemini = isGemini(s);
    const provTag = codex ? 'Codex' : gemini ? 'Gemini' : '';
    const meta = h(
      'span',
      { class: 'ui-hist__meta' },
      provTag ? h('span', { class: 'ui-prov ui-prov--xs', text: provTag }) : null,
      h('span', { class: 'ui-hist__project', text: project }),
      h('span', { class: 'ui-hist__time', text: fav && calendarDayDiff(s.lastAt, now) !== 0 ? `${dayLabel(s.lastAt, now)}, ${formatClock(s.lastAt, false)}` : formatClock(s.lastAt, false) }),
    );
    if (live) meta.append(h('span', { class: 'ui-hist__live', text: tr('aberta') }));
    const btn = h('button', { class: `ui-hist__item${live ? ' is-live' : ''}`, type: 'button' }, chip, h('span', { class: 'ui-hist__text' }, h('span', { class: 'ui-hist__title', text: title }), meta));
    btn.dataset.session = `${s.account}:${s.sessionId}`;
    const when = s.firstAt !== undefined && calendarDayDiff(s.firstAt, s.lastAt) !== 0 ? `${formatDateTime(s.firstAt)} → ${formatDateTime(s.lastAt)}` : s.firstAt !== undefined ? `${formatDateTime(s.firstAt)} → ${formatClock(s.lastAt, false)}` : formatDateTime(s.lastAt);
    setTitle(
      btn,
      [title, shortPath(s.project ?? s.projectDir), `${account?.name ?? s.account}${provTag ? ` (${provTag})` : ''} · ${when} · ${formatSize(s.size)}`, live ? tr('Ainda aberta: abre o terminal ao vivo do agente') : tr('Encerrada: abre a conversa no terminal')].join('\n'),
    );
    setAttr(btn, 'aria-label', `${title}, ${project}, ${account?.name ?? s.account}${provTag ? `, ${provTag}` : ''}, ${live ? tr('aberta') : tr('última atividade {0} às {1}', [dayLabel(s.lastAt, now).toLowerCase(), formatClock(s.lastAt, false)])}`);
    btn.addEventListener('click', () => {
      this.hide();
      this.terminal.openSession(s, this.button);
    });
    return btn;
  }

  /** Copia o comando de retomada (só texto; nada é executado nem enviado ao servidor). Sem área de transferência, mostra o comando num campo selecionado. */
  private copyButton(row: HTMLElement, command: string): HTMLButtonElement {
    const label = tr('Copiar comando para retomar');
    let timer: number | undefined;
    const b = iconButton(
      ICONS.copy,
      label,
      async () => {
        const ok = await copyText(command);
        window.clearTimeout(timer);
        b.classList.toggle('is-done', ok);
        b.innerHTML = ok ? ICONS.check : ICONS.copy;
        setTitle(b, ok ? tr('Copiado!') : tr('Não foi possível copiar'));
        if (ok) this.ctx.announce(tr('Copiado!'));
        else this.showFallback(row, command);
        timer = window.setTimeout(() => {
          b.classList.remove('is-done');
          b.innerHTML = ICONS.copy;
          setTitle(b, label);
        }, 1400);
      },
      'ui-icon-btn--sm ui-hist__copy',
    );
    return b;
  }

  private showFallback(row: HTMLElement, command: string): void {
    let field = row.querySelector<HTMLInputElement>('.ui-hist__fallback');
    if (!field) {
      field = h('input', { class: 'ui-hist__fallback', type: 'text', attrs: { 'aria-label': tr('Comando para retomar a sessão') } });
      field.readOnly = true;
      row.append(field);
    }
    field.value = command;
    field.focus();
    field.select();
  }

  private items(): HTMLButtonElement[] {
    return [...this.listEl.querySelectorAll<HTMLButtonElement>('.ui-hist__item')];
  }

  /** Setas, Home e End entre as sessões; seta para cima no primeiro volta à busca. */
  private onListKey(e: KeyboardEvent): void {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const items = this.items();
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    e.preventDefault();
    if (e.key === 'ArrowUp' && i === 0) return this.input.focus();
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
    items[next]?.focus();
  }

  private accountLabel(id: string): string {
    const a = this.ctx.account(id);
    return a ? `${a.name} ${a.short}` : id;
  }
}
