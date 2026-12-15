import { describe, expect, it } from 'vitest';
import { answerOf, commentHint, inlineSpans, kindLabel, markdownBlocks } from './inbox-model';

describe('pendências na página', () => {
  it('diz o que o comentário provoca e cala quando não dá para comentar', () => {
    expect(new Set(['reopens', 'wakes', 'silent'].map((e) => commentHint(e as 'wakes'))).size).toBe(3);
    expect(commentHint(undefined)).toBe('');
    expect(kindLabel('other')).toBeTruthy();
    expect([kindLabel('held', 'Carla'), kindLabel('asked', 'Carla')]).toEqual(['Com Carla', 'Carla pediu']);
  });

  it('monta a resposta só com o texto preenchido', () => {
    const q = { id: 'q', prompt: 'p', multi: false, required: true, allowOther: true, options: [] };
    expect(answerOf(q, ['a'], '  ')).toEqual({ questionId: 'q', optionIds: ['a'] });
    expect(answerOf(q, [], ' outra ')).toEqual({ questionId: 'q', optionIds: [], otherText: 'outra' });
  });

  it('lê o markdown simples e deixa o resto como texto', () => {
    expect(inlineSpans('a **b** `c` [d](https://x.io/y) *e*').map((s) => s.kind)).toEqual(['text', 'bold', 'text', 'code', 'text', 'link', 'text', 'italic']);
    expect(inlineSpans('[x](javascript:alert(1))')).toEqual([{ kind: 'text', text: '[x](javascript:alert(1))' }]);
    const blocks = markdownBlocks('# T\n\n1. um\n2. dois\n\n- a\n- b\n\nfim\nlinha');
    expect(blocks.map((b) => b.kind)).toEqual(['h', 'ol', 'ul', 'p']);
    expect(blocks[1]).toMatchObject({ items: [expect.anything(), expect.anything()] });
  });
});
