// "Ver execução" (modo equipe, specs/004-recentes-agenda-execucao/): no lugar do terminal, o que um agente do Paperclip
// está fazendo na execução atual (ou fez na última): o texto dele, as ferramentas (só nome e estado) e o resultado. Lê o
// registro em pedaços enquanto a janela está aberta. Texto do Paperclip sempre como texto.
import { tr } from '../../../shared/i18n';
import { mergeRunEvents } from '../../../shared/runlog';
import type { RunEvent, RunView } from '../../../shared/types';
import type { UiComponent, UiContext } from './context';
import { h, iconButton, setText } from './dom';
import { formatClock, formatDateTime } from './format';
import { ICONS } from './icons';

const POLL_MS = 3_000;
/** Aba escondida: só de vez em quando. */
const IDLE_MS = 15_000;

export class RunPanel implements UiComponent {
  readonly el: HTMLElement;
  private readonly title = h('h2', { text: tr('Execução') });
  private readonly status = h('p', { class: 'ui-inbox__note', role: 'status' });
  private readonly list = h('div', { class: 'ui-run__list' });
  private agentId = '';
  private run: string | undefined;
  private next = 0;
  private events: RunEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Pedido em andamento: resposta de outro agente é ignorada. */
  private seq = 0;

  constructor(private readonly ctx: UiContext) {
    const close = iconButton(ICONS.close, tr('Fechar execução'), () => this.hide(), 'ui-icon-btn--sm');
    this.el = h(
      'div',
      { class: 'ui-popover ui-inbox ui-run', role: 'dialog', tabIndex: -1, attrs: { 'aria-label': tr('Execução'), popover: 'auto' } },
      h('div', { class: 'ui-popover__head' }, this.title, close),
      h('div', { class: 'ui-inbox__body' }, this.status, this.list),
    );
    this.el.addEventListener('toggle', () => {
      if (!this.isOpen) this.stop();
      this.ctx.invalidate();
    });
  }

  render(): void {}

  get isOpen(): boolean {
    return this.el.matches(':popover-open');
  }

  get openAgentId(): string {
    return this.isOpen ? this.agentId : '';
  }

  hide(): void {
    if (this.isOpen) this.el.hidePopover();
  }

  toggle(agentId: string): void {
    if (this.isOpen && this.agentId === agentId) return this.hide();
    this.stop();
    this.agentId = agentId;
    this.run = undefined;
    this.next = 0;
    this.events = [];
    setText(this.title, tr('Execução de {0}', [this.ctx.agent(agentId)?.name ?? tr('agente')]));
    setText(this.status, tr('Carregando...'));
    this.list.replaceChildren();
    this.el.style.top = '64px';
    this.el.style.right = '12px';
    if (!this.isOpen) this.el.showPopover();
    this.el.focus();
    void this.poll();
  }

  private stop(): void {
    this.seq++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private async poll(): Promise<void> {
    const mine = ++this.seq;
    let wait = POLL_MS;
    try {
      const q = this.run ? `?run=${this.run}&offset=${this.next}` : '';
      const res = await fetch(`/api/team/run/${this.agentId}${q}`, { credentials: 'same-origin', cache: 'no-store' });
      const data = (await res.json().catch(() => null)) as (RunView & { error?: string }) | null;
      if (mine !== this.seq) return;
      // Sem acesso (conta desligada, ACL ou alcance da chave): o que já estava na tela sai.
      if (res.status === 403 || res.status === 404 || data?.linked === false) {
        this.run = undefined;
        this.next = 0;
        this.events = [];
        this.list.replaceChildren();
        setText(this.status, data?.linked === false ? tr('Sua conta do Paperclip ainda não está ligada ao escritório. Peça ao administrador.') : (data?.error ?? tr('agente não encontrado')));
        return;
      }
      if (!res.ok || !data || !('events' in data)) throw new Error(data?.error ?? tr('o Paperclip não respondeu; confira lá antes de repetir'));
      // Outra execução começou: a lista recomeça.
      if (data.run !== this.run) this.events = [];
      this.run = data.run;
      this.next = data.next;
      mergeRunEvents(this.events, data.events);
      setText(this.status, this.describe(data));
      this.draw(data.events.length > 0);
    } catch (e) {
      if (mine !== this.seq) return;
      setText(this.status, e instanceof Error ? e.message : String(e));
      wait = IDLE_MS;
    }
    if (mine === this.seq && this.isOpen) this.timer = setTimeout(() => void this.poll(), document.visibilityState === 'visible' ? wait : IDLE_MS);
  }

  private describe(v: RunView): string {
    if (!v.run) return tr('Este agente ainda não executou nada.');
    if (v.running) return v.startedAt ? tr('Rodando desde {0}.', [formatClock(v.startedAt, false)]) : tr('Rodando.');
    const when = v.finishedAt ?? v.startedAt;
    const how = v.status === 'succeeded' ? tr('concluída') : v.status === 'failed' ? tr('falhou') : v.status === 'cancelled' ? tr('cancelada') : (v.status ?? '');
    return when ? tr('Última execução: {0} em {1}.', [how, formatDateTime(when)]) : tr('Última execução: {0}.', [how]);
  }

  private draw(grew: boolean): void {
    // Quem rolou para cima para ler não é puxado para o fim.
    const atEnd = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 40;
    this.list.replaceChildren(...this.events.map((e) => this.row(e)));
    if (grew && atEnd) this.list.scrollTop = this.list.scrollHeight;
  }

  private row(e: RunEvent): HTMLElement {
    if (e.kind === 'text') return h('p', { class: 'ui-run__text', text: e.text });
    if (e.kind === 'result') return h('p', { class: 'ui-run__text ui-run__result', text: tr('Resultado: {0}', [e.text]) });
    if (e.kind === 'note') return h('p', { class: 'ui-inbox__meta', text: e.text });
    const state = e.status === 'done' ? tr('feito') : e.status === 'failed' ? tr('falhou') : tr('rodando');
    return h('p', { class: `ui-run__tool is-${e.status ?? 'running'}`, text: `${e.name ?? tr('ferramenta')} · ${state}` });
  }
}
