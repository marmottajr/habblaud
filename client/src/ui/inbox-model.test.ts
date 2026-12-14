import { describe, expect, it } from 'vitest';
import { answerOf, commentHint, kindLabel } from './inbox-model';

describe('pendências na página', () => {
  it('diz o que o comentário provoca e cala quando não dá para comentar', () => {
    expect(new Set(['reopens', 'wakes', 'silent'].map((e) => commentHint(e as 'wakes'))).size).toBe(3);
    expect(commentHint(undefined)).toBe('');
    expect(kindLabel('other')).toBeTruthy();
  });

  it('monta a resposta só com o texto preenchido', () => {
    const q = { id: 'q', prompt: 'p', multi: false, required: true, allowOther: true, options: [] };
    expect(answerOf(q, ['a'], '  ')).toEqual({ questionId: 'q', optionIds: ['a'] });
    expect(answerOf(q, [], ' outra ')).toEqual({ questionId: 'q', optionIds: [], otherText: 'outra' });
  });
});
