// Rótulos e respostas das pendências (sem DOM, testados em inbox-model.test.ts).
import { tr } from '../../../shared/i18n';
import type { InboxDetail, InboxItem, InboxQuestion } from '../../../shared/types';

export function kindLabel(kind: InboxItem['kind']): string {
  if (kind === 'review') return tr('Para revisar');
  if (kind === 'question') return tr('Pergunta do agente');
  if (kind === 'blocked') return tr('Travada');
  if (kind === 'recovery') return tr('Precisa de recuperação');
  return tr('Precisa de você');
}

/** O que um comentário vai provocar, dito antes do envio. */
export function commentHint(effect: InboxDetail['comment']): string {
  if (effect === 'reopens') return tr('O comentário reabre a tarefa e o agente volta a trabalhar.');
  if (effect === 'wakes') return tr('O comentário chama o agente.');
  if (effect === 'silent') return tr('O comentário fica na tarefa, mas ela continua esperando por você.');
  return '';
}

/** O que foi marcado numa pergunta, no formato que o servidor confere. */
export function answerOf(q: InboxQuestion, checked: readonly string[], other: string): { questionId: string; optionIds: string[]; otherText?: string } {
  const otherText = other.trim();
  return { questionId: q.id, optionIds: [...checked], ...(otherText ? { otherText } : {}) };
}
