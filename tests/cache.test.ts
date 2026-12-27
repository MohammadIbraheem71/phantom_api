import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { prefixCandidates, ThreadCache } from '../src/core/ThreadCache.js';
import type { NormalizedMessage } from '../src/types/openai.js';

const conv: NormalizedMessage[] = [
  { role: 'user', content: 'first' },
  { role: 'assistant', content: 'answer 1' },
  { role: 'user', content: 'second' },
  { role: 'assistant', content: 'answer 2' },
  { role: 'user', content: 'third' },
];

test('prefixCandidates hashes every user-ending prefix', () => {
  const candidates = prefixCandidates(conv);
  assert.deepEqual(candidates.map((c) => c.index), [0, 2, 4]);
  assert.equal(new Set(candidates.map((c) => c.hash)).size, 3);
});

test('ThreadCache finds longest matching prefix and persists to disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'phantom-cache-'));
  const file = join(dir, 'threads.json');
  try {
    const cache = new ThreadCache(file, 10);
    assert.equal(cache.findBest(conv), null);
    cache.remember(conv.slice(0, 3), 'https://gemini.google.com/app/abc123');

    const found = cache.findBest(conv);
    assert.deepEqual(found, {
      url: 'https://gemini.google.com/app/abc123',
      matchedThroughIndex: 2,
    });

    cache.remember(conv, 'https://gemini.google.com/app/abc123', 'final answer');
    assert.equal(cache.findBest(conv)?.answer, 'final answer');

    const reloaded = new ThreadCache(file, 10);
    assert.deepEqual(reloaded.findBest(conv), {
      url: 'https://gemini.google.com/app/abc123',
      matchedThroughIndex: 4,
      answer: 'final answer',
    });
    assert.ok(readFileSync(file, 'utf8').includes('abc123'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
