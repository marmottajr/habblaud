import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { hintedTranscriptKind } from '../sources/gemini/source';

describe('Gemini transcriptPath from hook events', () => {
  const root = join('tmp', 'gemini-account');
  it('accepts only known session layouts', () => {
    expect(hintedTranscriptKind(root, join(root, 'tmp', 'project', 'chats', 'session-123.jsonl'))).toBe('gemini-cli-jsonl');
    expect(hintedTranscriptKind(root, join(root, 'tmp', 'project', 'chats', 'session-123.json'))).toBe('gemini-cli-json');
    expect(hintedTranscriptKind(root, join(root, 'brain', '12345678-1234-1234-1234-123456789abc', '.system_generated', 'logs', 'transcript.jsonl'))).toBe('antigravity');
    expect(hintedTranscriptKind(root, join(root, 'antigravity', 'brain', '12345678-1234-1234-1234-123456789abc', '.system_generated', 'logs', 'transcript.jsonl'))).toBe('antigravity');
  });

  it('rejects hostile transcriptPath values inside and outside the account', () => {
    for (const path of [
      join(root, 'oauth_creds.json'),
      join(root, 'settings.json'),
      join(root, 'tmp', 'project', 'chats', 'oauth_creds.json'),
      join(root, 'brain', '12345678-1234-1234-1234-123456789abc', '.system_generated', 'logs', 'settings.json'),
      join(root, '..', 'other-account', 'tmp', 'project', 'chats', 'session-123.jsonl'),
    ]) expect(hintedTranscriptKind(root, path), path).toBeUndefined();
  });
});
