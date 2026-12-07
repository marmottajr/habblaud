import { join } from 'node:path';
import { expect, it } from 'vitest';
import { hintedTranscriptKind } from '../sources/gemini/source';

it('accepts only Gemini CLI transcript paths inside the account', () => {
  const root = join('tmp', 'gemini-account');
  expect(hintedTranscriptKind(root, join(root, 'tmp', 'project', 'chats', 'session-123.jsonl'))).toBe('gemini-cli-jsonl');
  expect(hintedTranscriptKind(root, join(root, 'tmp', 'project', 'chats', 'session-123.json'))).toBe('gemini-cli-json');
  for (const file of [
    join(root, 'oauth_creds.json'),
    join(root, 'settings.json'),
    join(root, 'tmp', 'project', 'chats', 'oauth_creds.json'),
    join(root, '..', 'other-account', 'tmp', 'project', 'chats', 'session-123.jsonl'),
  ]) expect(hintedTranscriptKind(root, file), file).toBeUndefined();
});
