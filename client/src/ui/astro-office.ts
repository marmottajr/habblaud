// Painel de observabilidade remoto. Mantém agentes Astro fora do snapshot e do estado do Habblaud World.
import { h, iconButton } from './dom';
import { tr } from '../../../shared/i18n';

type Data = {
  agents: Array<{ agent_id: string; name: string; current_status: string; current_tasks: Array<{ task_id: string; title: string; status: string }>; last_execution_status: string | null; last_execution: string | null }>;
  activity: Array<{ id: string; task_id: string | null; agent_id: string; status: string; started_at: string | null; duration_seconds: number | null }>;
  updated_at: string;
};

const ICON = '<svg class="ui-px-icon" width="20" height="20" viewBox="0 0 10 10" shape-rendering="crispEdges" aria-hidden="true"><path fill="currentColor" d="M1 1h8v2H1zM1 4h5v2H1zM1 7h8v2H1z"/></svg>';
const safeDate = (value: string | null): string => value ? new Date(value).toLocaleString() : tr('sem registro');
const prettyStatus = (value: string): string => value === 'executing' ? tr('Trabalhando') : value === 'idle' ? tr('Ocioso') : value;

export class AstroOfficePanel {
  readonly button: HTMLButtonElement;
  readonly el: HTMLDialogElement;
  private timer: ReturnType<typeof setInterval> | undefined;
  private busy = false;
  private opener: HTMLElement | null = null;
  private data: Data | undefined;
  private message: HTMLElement;
  private body: HTMLElement;

  constructor(mount: (element: HTMLElement) => void) {
    this.button = iconButton(ICON, tr('Atividade Astro AI Office'), () => this.toggle());
    this.button.setAttribute('aria-haspopup', 'dialog');
    this.message = h('p', { class: 'ui-astro__message', text: tr('Carregando…'), attrs: { role: 'status' } });
    this.body = h('div', { class: 'ui-astro__body' });
    this.el = h('dialog', { class: 'ui-dialog ui-astro', attrs: { 'aria-labelledby': 'ui-astro-title' } },
      h('div', { class: 'ui-dialog__head ui-astro__head' }, h('div', {}, h('h2', { text: tr('Atividade Astro AI Office'), attrs: { id: 'ui-astro-title' } }), h('p', { class: 'ui-astro__hint', text: tr('Dados operacionais sincronizados do Astro AI Office.') })),
        h('div', { class: 'ui-astro__actions' }, h('button', { class: 'ui-link-btn', type: 'button', text: tr('Atualizar'), on: { click: () => void this.load() } }), iconButton('<svg class="ui-px-icon" viewBox="0 0 10 10" aria-hidden="true"><path fill="currentColor" d="M2 1h6v1H5v1h4v6H1V3h3V2H2z"/></svg>', tr('Fechar (Esc)'), () => this.close(), 'ui-icon-btn--sm'))),
      h('div', { class: 'ui-astro__content' }, this.message, this.body));
    this.el.addEventListener('close', () => { this.stop(); this.button.setAttribute('aria-expanded', 'false'); if (this.opener?.isConnected) this.opener.focus({ preventScroll: true }); this.opener = null; });
    this.el.addEventListener('click', (e) => { if (e.target === this.el) this.close(); });
    this.el.addEventListener('keydown', (e) => e.stopPropagation());
    mount(this.el);
  }

  toggle(): void { this.el.open ? this.close() : this.open(); }
  open(): void {
    if (this.el.open) return;
    this.opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.el.showModal(); this.button.setAttribute('aria-expanded', 'true');
    void this.load(); this.timer = setInterval(() => void this.load(), 30_000);
  }
  close(): void { if (this.el.open) this.el.close(); }
  destroy(): void { this.stop(); this.el.remove(); this.button.remove(); }
  private stop(): void { if (this.timer) clearInterval(this.timer); this.timer = undefined; }

  private async load(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    if (!this.data) this.message.textContent = tr('Carregando…');
    try {
      const response = await fetch('/api/integrations/astro-ai-office', { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('offline');
      this.data = await response.json() as Data;
      this.message.textContent = tr('Atualizado às {0}', [new Date(this.data.updated_at).toLocaleTimeString()]);
      this.render();
    } catch {
      this.message.textContent = this.data ? tr('Sem conexão com o Astro AI Office. Exibindo a última atualização.') : tr('Astro AI Office indisponível. Verifique a conexão e tente novamente.');
    } finally { this.busy = false; }
  }

  private render(): void {
    const data = this.data;
    if (!data) return;
    this.body.replaceChildren();
    if (!data.agents.length) this.body.append(h('p', { class: 'ui-astro__empty', text: tr('Nenhum agente registrado no Astro AI Office.') }));
    else {
      const cards = h('section', { class: 'ui-astro__agents', attrs: { 'aria-label': tr('Agentes') } });
      for (const agent of data.agents) {
        const running = agent.current_status === 'executing';
        const stateClass = running ? 'is-running' : agent.current_status === 'idle' ? 'is-idle' : 'is-unknown';
        const tasks = agent.current_tasks;
        cards.append(h('article', { class: 'ui-astro__agent' }, h('div', { class: 'ui-astro__agent-title' }, h('strong', { text: agent.name }), h('span', { class: `ui-astro__status ${stateClass}`, text: prettyStatus(agent.current_status) })),
          h('code', { text: agent.agent_id }), h('span', { class: 'ui-astro__derived', text: tr('Status derivado') }),
          tasks.length ? null : h('p', { class: 'ui-astro__task', text: tr('Sem tarefa em execução.') }),
          ...tasks.map((task) => h('p', { class: 'ui-astro__task', text: `${task.title || tr('Tarefa')} · ${task.task_id}` })),
          h('p', { class: 'ui-astro__last', text: tr('Última execução: {0} · {1}', [agent.last_execution_status ?? tr('sem registro'), safeDate(agent.last_execution)]) })));
      }
      this.body.append(cards);
    }
    const activity = h('section', { class: 'ui-astro__activity' }, h('h3', { text: tr('Atividade recente') }));
    if (!data.activity.length) activity.append(h('p', { class: 'ui-astro__empty', text: tr('Nenhuma atividade registrada.') }));
    else {
      const list = h('ol', { class: 'ui-astro__events' });
      for (const event of data.activity) list.append(h('li', {}, h('div', {}, h('strong', { text: event.agent_id }), h('span', { class: 'ui-astro__event-status', text: event.status })),
        h('p', { text: tr('Tarefa: {0}', [event.task_id ?? tr('sem associação')]) }),
        h('time', { text: safeDate(event.started_at) }), event.duration_seconds === null ? null : h('span', { text: tr('{0}s', [String(event.duration_seconds)]) })));
      activity.append(list);
      this.body.append(activity);
    }
    if (!data.activity.length) this.body.append(activity);
  }
}
