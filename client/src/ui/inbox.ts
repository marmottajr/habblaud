// "Suas pendências" (modo equipe, specs/003-pendencias/): o botão com o total e a janela com a lista, a conversa de cada
// item e o que dá para fazer. Os dados são só da própria pessoa e vêm por pedidos próprios, fora do snapshot. A mesma
// janela, na visão `recent`, é "Recentes" (specs/004-recentes-agenda-execucao/): as tarefas concluídas, sem selo; na
// visão `team`, é "Equipe" (specs/007-aba-equipe/): o que está aberto com as outras pessoas, só para o administrador.
// Texto do Paperclip entra sempre como texto (textContent), nunca como HTML.
import { tr } from '../../../shared/i18n';
import { FILE_BYTES_MAX, FILES_BYTES_MAX, FILES_MAX } from '../../../shared/inbox-files';
import type { InboxDetail, InboxItem, InboxList, InboxQuestion, InboxView } from '../../../shared/types';
import { access } from '../net/access';
import type { UiComponent, UiContext } from './context';
import { h, iconButton, setAttr, setText } from './dom';
import { formatDateTime } from './format';
import { ICONS } from './icons';
import { answerOf, commentHint, kindLabel, markdownBlocks, type Span } from './inbox-model';

const POLL_MS = 60_000;
const INBOX_ICON =
  '<svg class="ui-px-icon" width="20" height="20" viewBox="0 0 10 10" shape-rendering="crispEdges" aria-hidden="true" focusable="false">' +
  '<path fill="currentColor" d="M1 1h8v1H1zM0 2h1v7H0zM9 2h1v7H9zM1 8h8v1H1zM1 5h2v1h1v1h2V6h1V5h2v1H7v1H6v1H4V7H3V6H1z"/></svg>';
const RECENT_ICON =
  '<svg class="ui-px-icon" width="20" height="20" viewBox="0 0 10 10" shape-rendering="crispEdges" aria-hidden="true" focusable="false">' +
  '<path fill="currentColor" d="M1 1h8v1H1zM0 2h1v7H0zM9 2h1v7H9zM1 8h8v1H1zM2 5h1v1h1v1h1V6h1V5h1V4h1v1H7v1H6v1H5v1H4V7H3V6H2z"/></svg>';
const TEAM_ICON =
  '<svg class="ui-px-icon" width="20" height="20" viewBox="0 0 10 10" shape-rendering="crispEdges" aria-hidden="true" focusable="false">' +
  '<path fill="currentColor" d="M2 1h2v2H2zM1 4h4v4H1zM6 2h2v2H6zM6 5h3v3H6z"/></svg>';

type Answer = ReturnType<typeof answerOf>;

const span = (s: Span): Node =>
  s.kind === 'text' ? document.createTextNode(s.text)
  : s.kind === 'link' ? h('a', { text: s.text, attrs: { href: s.href, target: '_blank', rel: 'noopener noreferrer' } })
  : h(s.kind === 'bold' ? 'strong' : s.kind === 'italic' ? 'em' : 'code', { text: s.text });

/** O markdown da tarefa como elementos: texto sempre por textContent, links só http(s). */
function markdown(source: string): HTMLElement {
  const box = h('div', { class: 'ui-inbox__text' });
  for (const b of markdownBlocks(source)) {
    if ('items' in b) box.append(h(b.kind, {}, ...b.items.map((i) => h('li', {}, ...i.map(span)))));
    else box.append(h('p', { class: b.kind === 'h' ? 'ui-inbox__heading' : '' }, ...b.spans.map(span)));
  }
  return box;
}

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** O arquivo como o servidor o recebe (base64). */
function encode(file: File): Promise<{ name: string; type: string; data: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, type: file.type, data: String(reader.result).split(',')[1] ?? '' });
    reader.onerror = () => reject(new Error(tr('não deu para ler o arquivo {0}', [file.name])));
    reader.readAsDataURL(file);
  });
}

class Refused extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export class Inbox implements UiComponent {
  readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private readonly badge = h('span', { class: 'ui-inbox__badge', hidden: true });
  private readonly body = h('div', { class: 'ui-inbox__body' });
  private list: InboxList | null = null;
  private error = '';
  private notice = '';
  /** Pedido de item em andamento: resposta de um anterior é ignorada. */
  private opening = 0;
  private loading = false;
  private detail: InboxDetail | null = null;
  private busy = false;
  /** Identifica o rascunho deste item: o reenvio não duplica o comentário. */
  private draft = '';
  /** Hora da última leitura do detalhe aberto. */
  private read = 0;
  /** Arquivos escolhidos para o envio: ficam aqui para sobreviver ao redesenho. */
  private picked: File[] = [];
  private started = false;
  /** Releitura periódica (visão Equipe) em andamento. */
  private polling = false;
  /** Geração das leituras da lista: resposta de uma anterior é descartada. */
  private loads = 0;

  constructor(
    private readonly ctx: UiContext,
    private readonly view: InboxView = 'mine',
  ) {
    const look = {
      mine: { icon: INBOX_ICON, title: tr('Suas pendências'), head: tr('Suas pendências'), close: tr('Fechar pendências') },
      recent: { icon: RECENT_ICON, title: tr('Recentes: tarefas concluídas'), head: tr('Recentes'), close: tr('Fechar recentes') },
      team: { icon: TEAM_ICON, title: tr('Equipe: o que está com as outras pessoas'), head: tr('Equipe'), close: tr('Fechar equipe') },
    }[view];
    this.button = iconButton(look.icon, look.title, () => this.toggle(), 'ui-btn-inbox');
    this.button.setAttribute('aria-haspopup', 'dialog');
    if (view === 'mine') this.button.append(this.badge);
    this.button.hidden = true;
    const close = iconButton(ICONS.close, look.close, () => this.hide(), 'ui-icon-btn--sm');
    this.el = h(
      'div',
      { class: 'ui-popover ui-inbox', role: 'dialog', tabIndex: -1, attrs: { 'aria-label': look.title, popover: 'auto' } },
      h('div', { class: 'ui-popover__head' }, h('h2', { text: look.head }), close),
      this.body,
    );
  }

  render(): void {
    const on = this.view === 'team' ? !!access().teamView : !!access().inbox;
    this.button.hidden = !on;
    // Perdeu o acesso (a ACL mudou): fecha e esquece o que já tinha lido, também o que ainda está chegando.
    if (!on && (this.list || this.detail || this.isOpen)) {
      this.opening++;
      this.list = null;
      this.detail = null;
      this.loading = false;
      this.hide();
      this.body.replaceChildren();
    }
    if (!on || this.started) return;
    this.started = true;
    // Equipe: relida enquanto aberta (a ACL pode tirar uma conta sem tirar a visão); a conversa aberta é conferida.
    if (this.view === 'team')
      return void setInterval(() => {
        if (!this.isOpen || document.visibilityState !== 'visible' || this.polling) return;
        // Uma releitura por vez: a do Paperclip pode passar de um minuto.
        this.polling = true;
        void (this.detail ? this.recheck(this.detail.ref) : this.load()).finally(() => (this.polling = false));
      }, POLL_MS);
    // Recentes não tem selo: só lê ao abrir.
    if (this.view === 'recent') return;
    void this.load();
    setInterval(() => {
      if (document.visibilityState === 'visible') void this.load();
    }, POLL_MS);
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
    // A conversa que ficou aberta continua como estava (texto, anexos, rascunho); só é conferida: pode ter saído do
    // acesso da pessoa.
    if (this.detail) void this.recheck(this.detail.ref);
    else this.draw();
    this.el.focus();
    void this.load();
  }

  private async call<T>(path: string, body?: unknown): Promise<T> {
    const failed = tr('o Paperclip não respondeu; confira lá antes de repetir');
    const res = await fetch(`/api/team/inbox${path}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    }).catch(() => {
      throw new Refused(failed, 0);
    });
    const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
    // 200 sem o JSON esperado (ex.: página de login) não é sucesso.
    const ok = !!data && (body !== undefined ? 'ok' in data : 'items' in data || 'ref' in data);
    if (!res.ok || !ok) throw new Refused(data?.error ?? failed, res.status);
    return data as T;
  }

  private async load(): Promise<void> {
    try {
      const gen = ++this.loads;
      const list = await this.call<InboxList>(this.view === 'mine' ? '' : `?view=${this.view}`);
      // Chegou uma leitura mais nova antes desta; ou (Equipe) o acesso caiu enquanto ela vinha.
      if (gen !== this.loads || (this.view === 'team' && !access().teamView)) return;
      this.list = list;
      this.error = '';
      // Conta desligada: a conversa aberta sai da tela.
      if (!this.list.linked && this.detail) this.back();
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      // Perdeu o acesso: a conversa aberta sai da tela.
      if (e instanceof Refused && (e.status === 401 || e.status === 403)) {
        this.list = null;
        if (this.detail) this.back(this.error);
      }
    }
    if (this.view !== 'mine') {
      if (this.isOpen && !this.detail && !this.loading) this.draw();
      return;
    }
    const n = this.list?.items.length ?? 0;
    setText(this.badge, String(n));
    this.badge.hidden = n === 0;
    setAttr(this.button, 'aria-label', n ? tr('Suas pendências: {0}', [n]) : tr('Suas pendências'));
    // Com um item aberto a janela não é redesenhada: não apaga o que a pessoa está escrevendo.
    if (this.isOpen && !this.detail && !this.loading) this.draw();
  }

  private draw(): void {
    if (this.detail) return this.drawDetail(this.detail);
    const children: Node[] = [];
    for (const text of [this.notice, this.error]) if (text) children.push(h('p', { class: 'ui-inbox__note', role: 'status', text }));
    if (this.error && this.list) children.push(h('p', { class: 'ui-inbox__note', text: tr('Última leitura: {0}', [formatDateTime(this.list.at)]) }));
    if (!this.list) {
      if (!this.error) children.push(h('p', { class: 'ui-inbox__note', text: tr('Carregando...') }));
    } else if (!this.list.linked) children.push(h('p', { class: 'ui-inbox__note', text: tr('Sua conta do Paperclip ainda não está ligada ao escritório. Peça ao administrador.') }));
    else {
      if (this.list.partial) children.push(h('p', { class: 'ui-inbox__note', role: 'status', text: tr('Parte da equipe não pôde ser lida agora; a lista pode estar incompleta.') }));
      if (!this.list.items.length) children.push(h('p', { class: 'ui-inbox__note', text: this.view === 'recent' ? tr('Nenhuma tarefa concluída por enquanto.') : this.view === 'team' ? tr('Nada aberto com a equipe.') : tr('Nada esperando por você.') }));
      for (const item of this.list.items) children.push(this.row(item));
    }
    this.body.replaceChildren(...children);
  }

  private meta(item: InboxItem): string {
    return [kindLabel(item.kind, item.person), item.identifier, item.agent, item.since ? formatDateTime(item.since) : ''].filter(Boolean).join(' · ');
  }

  private row(item: InboxItem): HTMLElement {
    return h(
      'button',
      { class: 'ui-inbox__item', type: 'button', on: { click: () => void this.open(item.ref) } },
      h('span', { class: 'ui-inbox__title', text: item.title }),
      h('span', { class: 'ui-inbox__meta', text: this.meta(item) }),
      item.why ? h('span', { class: 'ui-inbox__meta', text: item.why }) : null,
    );
  }

  private async open(ref: string): Promise<void> {
    const mine = ++this.opening;
    this.loading = true;
    this.notice = '';
    this.body.replaceChildren(h('p', { class: 'ui-inbox__note', text: tr('Carregando...') }));
    try {
      const detail = await this.call<InboxDetail>(`/${ref}`);
      if (mine !== this.opening) return;
      this.loading = false;
      this.detail = detail;
      this.read = Date.now();
      this.draft = crypto.randomUUID();
      this.picked = [];
      this.draw();
    } catch (e) {
      if (mine === this.opening) this.back(e instanceof Error ? e.message : String(e));
    }
  }

  /** Reabriu com a conversa na tela: confere de novo (acesso e permissões) sem apagar texto, anexos ou rascunho. */
  private async recheck(ref: string): Promise<void> {
    const mine = this.opening;
    try {
      const detail = await this.call<InboxDetail>(`/${ref}`);
      if (mine === this.opening && this.detail) this.redraw(detail, '');
    } catch (e) {
      if (mine !== this.opening) return;
      // Recusa (sessão, acesso ou item que sumiu) tira a conversa; falha de rede só avisa.
      if (e instanceof Refused && [401, 403, 404].includes(e.status)) return this.back(e.message);
      const status = this.body.querySelector('.ui-inbox__status');
      if (status && this.detail) setText(status, tr('Não deu para conferir agora. Última leitura: {0}', [formatDateTime(this.read)]));
    }
  }

  private back(message = ''): void {
    this.opening++;
    this.loading = false;
    this.detail = null;
    this.notice = message;
    this.draw();
    if (message) this.ctx.announce(message);
    void this.load();
  }

  /** O que foi escrito e marcado, pelo nome de cada campo. */
  private typed(): Map<string, string | boolean> {
    const fields = this.body.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-key]');
    return new Map([...fields].map((f) => [f.dataset.key!, f instanceof HTMLInputElement ? f.checked : f.value]));
  }

  /** Desenha o detalhe novo devolvendo o que estava escrito e marcado (anexos e rascunho ficam no objeto). */
  private redraw(detail: InboxDetail, message: string, typed = this.typed()): void {
    this.detail = detail;
    this.read = Date.now();
    this.draw();
    for (const f of this.body.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-key]')) {
      const v = typed.get(f.dataset.key!);
      if (typeof v === 'string') f.value = v;
      else if (v !== undefined && f instanceof HTMLInputElement) f.checked = v;
    }
    const status = this.body.querySelector('.ui-inbox__status');
    if (status) setText(status, message);
  }

  /** O item mudou: traz o estado novo sem apagar o que a pessoa escreveu. */
  private async refresh(ref: string, message: string): Promise<void> {
    const typed = this.typed();
    const mine = ++this.opening;
    try {
      const detail = await this.call<InboxDetail>(`/${ref}`);
      if (mine !== this.opening) return;
      this.redraw(detail, message, typed);
    } catch {
      if (mine === this.opening) this.back(message);
    }
  }

  private drawDetail(d: InboxDetail): void {
    const status = h('p', { class: 'ui-inbox__note ui-inbox__status', role: 'status' });
    const children: Node[] = [
      h('button', { class: 'ui-link-btn ui-inbox__back', type: 'button', text: tr('Voltar para a lista'), on: { click: () => this.back() } }),
      h('h3', { class: 'ui-inbox__heading', text: d.title }),
      h('p', { class: 'ui-inbox__meta', text: this.meta(d) }),
    ];
    const files = d.files ? this.fileList(d.ref, d.files) : null;
    if (d.href) children.push(h('a', { class: 'ui-link-btn', text: tr('Abrir no Paperclip'), attrs: { href: d.href, target: '_blank', rel: 'noopener noreferrer' } }));
    if (d.why) children.push(h('p', { class: 'ui-inbox__note', text: d.why }));
    if (d.description) children.push(markdown(d.description));
    for (const c of d.comments) {
      children.push(
        h(
          'div',
          { class: `ui-inbox__comment${c.mine ? ' is-mine' : ''}` },
          h('p', { class: 'ui-inbox__meta', text: `${c.mine ? tr('Você') : c.author} · ${formatDateTime(c.at)}` }),
          markdown(c.body),
        ),
      );
    }

    if (files) children.push(files);
    if (d.filesError) children.push(h('p', { class: 'ui-inbox__note', text: tr('Não deu para carregar os anexos; volte e abra de novo.') }));

    const send = async (verb: string, extra: Record<string, unknown>) => {
      if (this.busy) return;
      this.busy = true;
      setText(status, tr('Enviando...'));
      // A pessoa pode abrir outro item enquanto envia: a resposta não mexe nele.
      const shown = this.opening;
      try {
        const attach = verb === 'comment' || verb === 'changes' ? { files: await Promise.all(this.picked.map(encode)), draft: this.draft } : {};
        await this.call(`/${d.ref}/${verb}`, { rev: d.rev, ...attach, ...extra });
        if (shown === this.opening) this.back(tr('Feito.'));
        else {
          this.ctx.announce(tr('Feito.'));
          void this.load();
        }
      } catch (e) {
        // O texto digitado continua na tela: a pessoa decide se manda de novo.
        const message = e instanceof Error ? e.message : String(e);
        const code = e instanceof Refused ? e.status : 0;
        if (shown !== this.opening) this.ctx.announce(message);
        // Sumiu ou a pessoa perdeu o acesso: a conversa sai da tela.
        else if (code === 403 || code === 404) this.back(message);
        else {
          setText(status, message);
          if (code === 409) await this.refresh(d.ref, message);
        }
      } finally {
        this.busy = false;
      }
    };

    if (d.questions) children.push(this.form(d.questions, (answers) => void send('answer', { answers })));

    const actions: Node[] = [];
    let field: HTMLTextAreaElement | null = null;
    if (d.changes || d.comment) {
      field = h('textarea', { class: 'ui-inbox__input', attrs: { 'data-key': 'comment', rows: 3, maxlength: 4000, 'aria-label': tr('Seu texto'), placeholder: tr('Seu texto') } });
      children.push(field, this.picker(status));
      if (d.comment) children.push(h('p', { class: 'ui-inbox__note', text: commentHint(d.comment) }));
    }
    const typed = () => field?.value.trim() ?? '';
    if (d.approve) {
      // Dois cliques: aprovar conclui a tarefa.
      let armed = false;
      const approve = h('button', {
        class: 'ui-btn',
        type: 'button',
        text: d.kind === 'task' ? tr('Concluir') : tr('Aprovar'),
        on: {
          click: () => {
            if (armed) return void send('approve', {});
            armed = true;
            approve.textContent = d.kind === 'task' ? tr('Confirmar conclusão') : tr('Confirmar aprovação');
          },
        },
      });
      actions.push(approve);
    }
    if (d.changes) {
      actions.push(h('button', { class: 'ui-btn', type: 'button', text: tr('Pedir mudanças a {0}', [d.changes]), on: { click: () => (typed() ? void send('changes', { text: typed() }) : field?.focus()) } }));
    }
    if (d.comment) {
      actions.push(h('button', { class: 'ui-btn', type: 'button', text: tr('Comentar'), on: { click: () => (typed() || this.picked.length ? void send('comment', { text: typed() }) : field?.focus()) } }));
    }
    if (actions.length) children.push(h('div', { class: 'ui-inbox__actions' }, ...actions));
    children.push(status);
    this.body.replaceChildren(...children);
    this.body.scrollTop = 0;
  }

  private fileList(ref: string, files: NonNullable<InboxDetail['files']>): HTMLElement {
    const list = h('ul', { class: 'ui-inbox__files', attrs: { 'aria-label': tr('Anexos') } });
    for (const f of files) {
      const url = `/api/team/inbox/${ref}/files/${f.id}`;
      list.append(
        h(
          'li',
          {},
          h('span', { class: 'ui-inbox__file', text: f.size ? `${f.name} (${size(f.size)})` : f.name }),
          f.open ? h('a', { class: 'ui-link-btn', text: tr('Abrir'), attrs: { href: url, target: '_blank', rel: 'noopener noreferrer' } }) : null,
          h('a', { class: 'ui-link-btn', text: tr('Baixar'), attrs: { href: `${url}?download=1`, download: '' } }),
        ),
      );
    }
    return list;
  }

  /** O campo de arquivos, com o que já foi escolhido e como tirar. */
  private picker(status: HTMLElement): HTMLElement {
    const chosen = h('ul', { class: 'ui-inbox__files' });
    const show = () => {
      chosen.replaceChildren(
        ...this.picked.map((f) =>
          h(
            'li',
            {},
            h('span', { class: 'ui-inbox__file', text: `${f.name} (${size(f.size)})` }),
            h('button', { class: 'ui-link-btn', type: 'button', text: tr('Tirar'), on: { click: () => ((this.picked = this.picked.filter((x) => x !== f)), show()) } }),
          ),
        ),
      );
    };
    const input = h('input', {
      type: 'file',
      class: 'ui-inbox__picker',
      attrs: { multiple: '', 'aria-label': tr('Anexar arquivos') },
      on: {
        change: () => {
          const next = [...this.picked, ...(input.files ?? [])];
          input.value = '';
          const tooBig = next.length > FILES_MAX || next.some((f) => f.size > FILE_BYTES_MAX) || next.reduce((n, f) => n + f.size, 0) > FILES_BYTES_MAX;
          if (tooBig) return setText(status, tr('arquivos demais ou grandes demais (até 5, 10 MB cada, 20 MB no total)'));
          this.picked = next;
          setText(status, '');
          show();
        },
      },
    });
    show();
    return h('div', { class: 'ui-inbox__attach' }, input, chosen);
  }

  private form(questions: InboxQuestion[], submit: (answers: Answer[]) => void): HTMLElement {
    const read: (() => Answer)[] = [];
    const fields = questions.map((q, i) => {
      const inputs: HTMLInputElement[] = [];
      const other = q.allowOther || q.options.some((o) => o.freeText) ? h('textarea', { class: 'ui-inbox__input', attrs: { 'data-key': `other:${q.id}`, rows: 2, maxlength: 4000, 'aria-label': tr('Outra resposta'), placeholder: tr('Outra resposta') } }) : null;
      const set = h('fieldset', { class: 'ui-inbox__question' }, h('legend', { text: q.prompt }), q.help ? h('p', { class: 'ui-inbox__note', text: q.help }) : null);
      for (const o of q.options) {
        const input = h('input', { type: q.multi ? 'checkbox' : 'radio', attrs: { 'data-key': `option:${q.id}:${o.id}`, name: `inbox-q${i}`, value: o.id } });
        inputs.push(input);
        set.append(h('label', { class: 'ui-inbox__option' }, input, h('span', { text: o.description ? `${o.label} — ${o.description}` : o.label })));
      }
      if (other) set.append(other);
      read.push(() => answerOf(q, inputs.filter((x) => x.checked).map((x) => x.value), other?.value ?? ''));
      return set;
    });
    const button = h('button', { class: 'ui-btn', type: 'button', text: tr('Enviar respostas'), on: { click: () => submit(read.map((r) => r())) } });
    return h('div', { class: 'ui-inbox__form' }, ...fields, button);
  }
}
