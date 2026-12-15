// "Agenda" (modo equipe, specs/004-recentes-agenda-execucao/): as próximas execuções das rotinas do Paperclip, por dia,
// com "Rodar agora". A lista também dá ao card do agente a próxima rotina dele. Dados só da própria pessoa, por pedido
// próprio; texto do Paperclip sempre como texto.
import { cronText } from '../../../shared/cron-text';
import { tr } from '../../../shared/i18n';
import type { AgendaItem, AgendaList } from '../../../shared/types';
import { access } from '../net/access';
import type { UiComponent, UiContext } from './context';
import { h, iconButton } from './dom';
import { formatClock, formatDateTime } from './format';
import { ICONS } from './icons';

/** A lista que o card do agente usa é relida de tempos em tempos (a janela relê ao abrir). */
const POLL_MS = 5 * 60_000;
const ICON =
  '<svg class="ui-px-icon" width="20" height="20" viewBox="0 0 10 10" shape-rendering="crispEdges" aria-hidden="true" focusable="false">' +
  '<path fill="currentColor" d="M2 0h1v1h4V0h1v1h2v9H0V1h2zM1 3v6h8V3zM2 4h2v2H2z"/></svg>';

/** "Hoje", "Amanhã" ou a data, para separar a lista por dia. */
export function dayLabel(at: number, now: number): string {
  const day = (t: number) => new Date(t).toDateString();
  if (day(at) === day(now)) return tr('Hoje');
  if (day(at) === day(now + 86_400_000)) return tr('Amanhã');
  return new Date(at).toLocaleDateString(undefined, { weekday: 'long', day: '2-digit', month: '2-digit' });
}

export class Agenda implements UiComponent {
  readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private readonly body = h('div', { class: 'ui-inbox__body' });
  private list: AgendaList | null = null;
  private error = '';
  private notice = '';
  private started = false;
  private busy = false;
  /** Um id por rotina até o disparo dar certo: se a resposta se perder, o reenvio não roda duas vezes. */
  private readonly drafts = new Map<string, string>();

  constructor(private readonly ctx: UiContext) {
    this.button = iconButton(ICON, tr('Agenda: próximas rotinas (M)'), () => this.toggle(), 'ui-btn-inbox');
    this.button.setAttribute('aria-haspopup', 'dialog');
    this.button.hidden = true;
    const close = iconButton(ICONS.close, tr('Fechar agenda'), () => this.hide(), 'ui-icon-btn--sm');
    this.el = h(
      'div',
      { class: 'ui-popover ui-inbox', role: 'dialog', tabIndex: -1, attrs: { 'aria-label': tr('Agenda'), popover: 'auto' } },
      h('div', { class: 'ui-popover__head' }, h('h2', { text: tr('Agenda') }), close),
      this.body,
    );
  }

  render(): void {
    const on = !!access().inbox;
    this.button.hidden = !on;
    if (!on || this.started) return;
    this.started = true;
    void this.load();
    setInterval(() => {
      if (document.visibilityState === 'visible') void this.load();
    }, POLL_MS);
  }

  /** A próxima rotina de um agente do escritório, da última leitura. */
  nextFor(agentId: string): AgendaItem | undefined {
    // Horário que já passou não é o próximo (a lista é relida de tempos em tempos).
    const now = this.ctx.now();
    return this.list?.items.find((i) => i.agentId === agentId && i.next !== undefined && i.next > now);
  }

  private get isOpen(): boolean {
    return this.el.matches(':popover-open');
  }

  private hide(): void {
    if (this.isOpen) this.el.hidePopover();
  }

  toggle(): void {
    if (this.isOpen) return this.hide();
    const r = this.button.getBoundingClientRect();
    this.el.style.top = `${Math.round(r.bottom + 8)}px`;
    this.el.style.right = `${Math.max(8, Math.round(innerWidth - r.right - 4))}px`;
    this.el.showPopover();
    this.notice = '';
    this.draw();
    this.el.focus();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const res = await fetch('/api/team/agenda', { credentials: 'same-origin', cache: 'no-store' });
      const data = (await res.json().catch(() => null)) as (AgendaList & { error?: string }) | null;
      if (!res.ok || !data || !('items' in data)) throw new Error(data?.error ?? tr('o Paperclip não respondeu; confira lá antes de repetir'));
      this.list = data;
      this.error = '';
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    }
    if (this.isOpen && !this.busy) this.draw();
    this.ctx.invalidate();
  }

  private async run(item: AgendaItem, button: HTMLButtonElement): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    button.disabled = true;
    try {
      const res = await fetch(`/api/team/agenda/${item.ref}/run`, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ draft: this.drafts.get(item.routine) ?? this.drafts.set(item.routine, crypto.randomUUID()).get(item.routine) }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !data?.ok) throw new Error(data?.error ?? tr('o Paperclip não respondeu; confira lá antes de repetir'));
      this.drafts.delete(item.routine);
      this.notice = tr('"{0}" vai rodar agora.', [item.title]);
    } catch (e) {
      this.notice = e instanceof Error ? e.message : String(e);
    } finally {
      this.busy = false;
    }
    this.ctx.announce(this.notice);
    this.draw();
  }

  private draw(): void {
    const children: Node[] = [];
    for (const text of [this.notice, this.error]) if (text) children.push(h('p', { class: 'ui-inbox__note', role: 'status', text }));
    if (!this.list) {
      if (!this.error) children.push(h('p', { class: 'ui-inbox__note', text: tr('Carregando...') }));
    } else if (!this.list.linked) children.push(h('p', { class: 'ui-inbox__note', text: tr('Sua conta do Paperclip ainda não está ligada ao escritório. Peça ao administrador.') }));
    else if (!this.list.items.length) children.push(h('p', { class: 'ui-inbox__note', text: tr('Nenhuma rotina agendada.') }));
    else {
      const now = Date.now();
      let group = '';
      for (const item of this.list.items) {
        const label = item.next !== undefined ? dayLabel(item.next, now) : tr('Pausadas ou sem horário');
        if (label !== group) children.push(h('h3', { class: 'ui-inbox__heading', text: (group = label) }));
        children.push(this.row(item));
      }
    }
    this.body.replaceChildren(...children);
  }

  private row(item: AgendaItem): HTMLElement {
    // O horário do cron é o do fuso da rotina; o próximo horário é mostrado na hora local.
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const text = cronText(item.cron);
    const repeat = text && item.timezone && item.timezone !== local ? `${text} (${item.timezone})` : text;
    const last = item.last ? (item.last.ok ? tr('última: ok em {0}', [formatDateTime(item.last.at)]) : tr('última: falhou em {0}', [formatDateTime(item.last.at)])) : '';
    const meta = [item.agent, repeat, item.paused ? tr('pausada') : '', last].filter(Boolean).join(' · ');
    // Só para quem opera a conta (o servidor confere de novo).
    const button = item.canRun ? h('button', { class: 'ui-link-btn', type: 'button', text: tr('Rodar agora') }) : null;
    button?.addEventListener('click', () => void this.run(item, button));
    return h(
      'div',
      { class: 'ui-inbox__item' },
      h('span', { class: 'ui-inbox__title', text: item.next !== undefined ? `${formatClock(item.next, false)} · ${item.title}` : item.title }),
      meta ? h('span', { class: 'ui-inbox__meta', text: meta }) : null,
      button,
    );
  }
}
