// Rótulos e respostas das pendências (sem DOM, testados em inbox-model.test.ts).
import { tr } from '../../../shared/i18n';
import type { InboxDetail, InboxItem, InboxQuestion } from '../../../shared/types';

export function kindLabel(kind: InboxItem['kind'], person?: string): string {
  if (kind === 'held') return tr('Com {0}', [person ?? tr('pessoa')]);
  if (kind === 'asked') return tr('{0} pediu', [person ?? tr('pessoa')]);
  if (kind === 'review') return tr('Para revisar');
  if (kind === 'question') return tr('Pergunta do agente');
  if (kind === 'blocked') return tr('Travada');
  if (kind === 'recovery') return tr('Precisa de recuperação');
  if (kind === 'done') return tr('Concluída');
  if (kind === 'task') return tr('Tarefa para você');
  if (kind === 'sent') return tr('Você pediu');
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

/** Pedaço de texto em linha: o que o markdown das tarefas usa no dia a dia. */
export type Span = { kind: 'text' | 'bold' | 'italic' | 'code'; text: string } | { kind: 'link'; text: string; href: string };
export type Block = { kind: 'p' | 'h'; spans: Span[] } | { kind: 'ul' | 'ol'; items: Span[][] };

const INLINE = /\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]+)\)|(?<![*\w])\*([^*\n]+)\*(?![*\w])/g;

export function inlineSpans(line: string): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const m of line.matchAll(INLINE)) {
    if (m.index > at) out.push({ kind: 'text', text: line.slice(at, m.index) });
    if (m[1] !== undefined) out.push({ kind: 'bold', text: m[1] });
    else if (m[2] !== undefined) out.push({ kind: 'code', text: m[2] });
    else if (m[3] !== undefined) out.push({ kind: 'link', text: m[3], href: m[4] });
    else out.push({ kind: 'italic', text: m[5] });
    at = m.index + m[0].length;
  }
  if (at < line.length) out.push({ kind: 'text', text: line.slice(at) });
  return out;
}

/** Texto em markdown simples como blocos; nada vira HTML, a página monta elementos com textContent. */
export function markdownBlocks(source: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: 'p', spans: inlineSpans(para.join('\n')) });
    para = [];
  };
  for (const line of source.split('\n')) {
    const item = /^\s*(?:([-*])|(\d+)[.)])\s+(.*)$/.exec(line);
    const head = /^#{1,6}\s+(.*)$/.exec(line);
    if (!line.trim()) flush();
    else if (head) (flush(), blocks.push({ kind: 'h', spans: inlineSpans(head[1]) }));
    else if (item) {
      flush();
      const kind = item[1] ? 'ul' : 'ol';
      const last = blocks.at(-1);
      if (last && last.kind === kind) last.items.push(inlineSpans(item[3]));
      else blocks.push({ kind, items: [inlineSpans(item[3])] });
    } else para.push(line);
  }
  flush();
  return blocks;
}
