// Linha de agente (avatar, nome, conta, papel, status e atividade), usada na barra lateral e na gaveta.
// Com o turno terminado e uma pergunta de fim de turno esperando (AgentInfo.reply), a linha de atividade mostra a
// pergunta: é por ela que se vê, da barra lateral, quem está esperando uma resposta (responder é na gaveta ou no
// terminal, ui/reply.ts).
import type { AccountInfo, AgentInfo } from '../../../shared/types';
import { createAvatar, updateAvatar, type AvatarSize } from './avatar';
import { h, setAttr, setHidden, setStyleVar, setText, setTitle, setVariant } from './dom';
import { formatDuration } from './format';
import { activityFallback, shellLine, shellWaitIn, statusLabel } from './model';
import { replyActivity } from './reply';
import {
  createAccountChip,
  createActivityLine,
  createRoleBadge,
  createStatusDot,
  updateAccountChip,
  updateActivityLine,
  updateRoleBadge,
  updateShellActivityLine,
  updateStatusDot,
} from './widgets';
import { tr } from '../../../shared/i18n';

interface RowRefs {
  avatar: HTMLElement;
  name: HTMLElement;
  chip: HTMLElement;
  accLabel: HTMLElement;
  role: HTMLElement;
  dot: HTMLElement;
  activity: HTMLElement;
  /** Título da sessão (do que se trata), como no hover do personagem. */
  task: HTMLElement;
  /** Há quanto tempo está ocioso (no lugar do "Principal"). */
  since: HTMLElement;
  size: AvatarSize;
}

const refs = new WeakMap<HTMLElement, RowRefs>();

export function createAgentRow(agent: AgentInfo, onPick: (id: string) => void, size: AvatarSize = 'md'): HTMLButtonElement {
  const avatar = createAvatar(agent, size);
  const name = h('span', { class: 'ui-agent__name' });
  const chip = createAccountChip('sm');
  const accLabel = h('span', { class: 'ui-agent__acc', hidden: true });
  const role = createRoleBadge();
  const dot = createStatusDot();
  const activity = createActivityLine();
  const task = h('span', { class: 'ui-agent__task', hidden: true });
  const since = h('span', { class: 'ui-agent__since', hidden: true });
  const row = h(
    'button',
    { class: 'ui-agent', type: 'button' },
    avatar,
    h('span', { class: 'ui-agent__main' }, h('span', { class: 'ui-agent__top' }, name, chip, accLabel, since, role), task, activity),
    dot,
  );
  row.dataset.id = agent.id;
  row.addEventListener('click', () => onPick(row.dataset.id!));
  refs.set(row, { avatar, name, chip, accLabel, role, dot, activity, task, since, size });
  return row;
}

/**
 * `now` = relógio do servidor (cronômetro do shell e limiar dos comandos longos em primeiro plano);
 * `agents` = agentes do escritório (shells que um subagente deixou rodando contam para o principal).
 */
export function updateAgentRow(
  row: HTMLElement,
  agent: AgentInfo,
  account: AccountInfo | undefined,
  selected: boolean,
  now: number,
  agents: readonly AgentInfo[] = [],
): void {
  const r = refs.get(row);
  if (!r) return;
  row.dataset.id = agent.id;
  updateAvatar(r.avatar, agent, r.size);
  setStyleVar(row, '--acc', account?.color ?? '#8b98b3');
  setText(r.name, agent.name);
  updateAccountChip(r.chip, account, agent.account, agent.provider);
  const accTag = account?.provider === 'gemini' && account.name.includes('·') ? account.name.split('·').slice(1).join('·').trim() : '';
  setText(r.accLabel, accTag);
  setTitle(r.accLabel, account?.name ?? '');
  setHidden(r.accLabel, !accTag);
  updateRoleBadge(r.role, agent);
  const title = agent.title?.trim() ?? '';
  setText(r.task, title);
  setTitle(r.task, title);
  setHidden(r.task, !title);
  // Agente principal ocioso há 1 min ou mais: o tempo aparece no lugar do "Principal".
  const idleFor = agent.kind === 'main' && agent.status === 'idle' && agent.statusSince ? now - agent.statusSince : 0;
  const showIdle = idleFor >= 60_000;
  setText(r.since, showIdle ? tr('ocioso {0}', [formatDuration(idleFor)]) : '');
  setTitle(r.since, showIdle ? tr('Ocioso há {0}', [formatDuration(idleFor)]) : '');
  setHidden(r.since, !showIdle);
  setHidden(r.role, showIdle);
  // Esperando um shell (ou parado num comando longo): ampulheta no ponto e o cronômetro na linha de atividade.
  const wait = shellWaitIn(agent, agents, now);
  const status = wait ? 'shell' : agent.status;
  updateStatusDot(r.dot, status);
  // Turno terminado com uma pergunta esperando resposta: a linha mostra a pergunta, não o último passo dele.
  const asking = wait ? undefined : replyActivity(agent);
  if (wait) updateShellActivityLine(r.activity, wait, now);
  else updateActivityLine(r.activity, asking ?? agent.activity, activityFallback(agent));
  setVariant(row, 'is-', status);
  row.classList.toggle('is-selected', selected);
  setAttr(row, 'aria-current', selected ? 'true' : null);
  // Para leitores de tela, o tempo em minutos (o cronômetro mudaria o rótulo a cada segundo).
  const doing = wait ? tr('{0}, há {1}', [shellLine(wait, now).label, formatDuration(now - wait.since)]) : (asking ?? agent.activity)?.text;
  setAttr(
    row,
    'aria-label',
    `${agent.name}, ${agent.kind === 'main' ? tr('agente principal') : tr('subagente {0}', [agent.role])}, ${account?.name ?? agent.account}${agent.provider === 'codex' ? ' (Codex)' : agent.provider === 'gemini' ? ' (Gemini)' : agent.provider === 'grok' ? ' (Grok Build)' : ''}, ${statusLabel(status)}${doing ? `: ${doing}` : ''}`,
  );
}
