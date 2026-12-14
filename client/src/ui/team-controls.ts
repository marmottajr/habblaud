// Modo equipe: pedir trabalho novo e (admin) pausar, retomar ou cancelar a execução de um agente do Paperclip.
// Só aparece para quem tem papel na conta do agente (AgentInfo.team, posto pelo servidor, que confere de novo).
import type { AgentInfo } from '../../../shared/types';
import { tr } from '../../../shared/i18n';
import { h, setHidden, setText } from './dom';

export class TeamControls {
  readonly el: HTMLElement;
  private agentId = '';
  private busy = false;
  private title: HTMLInputElement;
  private description: HTMLTextAreaElement;
  private create: HTMLButtonElement;
  private pause: HTMLButtonElement;
  private resume: HTMLButtonElement;
  private cancel: HTMLButtonElement;
  private status: HTMLElement;

  constructor() {
    this.title = h('input', { class: 'ui-perm__reason ui-team__title', type: 'text', attrs: { maxlength: 200, placeholder: tr('Título da tarefa'), 'aria-label': tr('Título da tarefa') } });
    this.description = h('textarea', { class: 'ui-perm__reason', attrs: { rows: 2, maxlength: 4000, placeholder: tr('Detalhes (opcional)'), 'aria-label': tr('Detalhes (opcional)') } });
    this.create = h('button', { class: 'ui-btn', type: 'submit' }, tr('Pedir trabalho'));
    const form = h('form', { class: 'ui-team__form' }, this.title, this.description, this.create);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const title = this.title.value.trim();
      if (!title) return this.title.focus();
      void this.post('issues', { title, description: this.description.value.trim() }, tr('Tarefa criada.'), () => form.reset());
    });
    this.pause = h('button', { class: 'ui-btn', type: 'button', on: { click: () => void this.post('pause', {}, tr('Agente pausado.')) } }, tr('⏸ Pausar'));
    this.resume = h('button', { class: 'ui-btn', type: 'button', on: { click: () => void this.post('resume', {}, tr('Agente retomado.')) } }, tr('▶ Retomar'));
    this.cancel = h(
      'button',
      {
        class: 'ui-btn',
        type: 'button',
        on: {
          click: () => {
            if (window.confirm(tr('Cancelar a execução em andamento?'))) void this.post('cancel', {}, tr('Execução cancelada.'));
          },
        },
      },
      tr('✕ Cancelar execução'),
    );
    this.status = h('p', { class: 'ui-msg__tip', attrs: { role: 'status' }, hidden: true });
    this.el = h('div', { class: 'ui-team' }, form, h('div', { class: 'ui-perm__actions' }, this.pause, this.resume, this.cancel), this.status);
  }

  /** false = sem nada para mostrar (quem chama esconde a seção). */
  render(agent: AgentInfo | undefined): boolean {
    const team = agent?.team;
    if (!agent || !team) return false;
    if (agent.id !== this.agentId) {
      this.agentId = agent.id;
      this.title.value = this.description.value = '';
      this.say('');
    }
    const admin = team.role === 'admin';
    setHidden(this.pause, !admin || team.paused);
    setHidden(this.resume, !admin || !team.paused);
    setHidden(this.cancel, !admin || !team.running);
    return true;
  }

  private say(text: string): void {
    setHidden(this.status, !text);
    setText(this.status, text);
  }

  private async post(action: string, body: object, done: string, after?: () => void): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    const id = this.agentId;
    this.say(tr('Enviando a resposta…'));
    let message = done;
    try {
      const res = await fetch(`/api/team/agents/${encodeURIComponent(id)}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.ok) after?.();
      else message = ((await res.json().catch(() => undefined)) as { error?: string } | undefined)?.error ?? tr('erro {0}', [res.status]);
    } catch {
      message = tr('Não foi possível falar com o Habblaud.');
    }
    this.busy = false;
    if (id === this.agentId) this.say(message);
  }
}
