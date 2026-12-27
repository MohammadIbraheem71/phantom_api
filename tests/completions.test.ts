import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeMessages, resolveModel } from '../src/core/completions.js';
import { BadRequestError } from '../src/errors.js';
import type { ChatCompletionRequest } from '../src/types/openai.js';

test('resolveModel accepts default/aliases and rejects unknown', () => {
  assert.equal(resolveModel(undefined), 'phantom-gemini');
  assert.equal(resolveModel('default'), 'phantom-gemini');
  assert.equal(resolveModel('gemini'), 'phantom-gemini');
  assert.equal(resolveModel('phantom-gemini'), 'phantom-gemini');
  assert.throws(() => resolveModel('gpt-4o'), BadRequestError);
});

test('normalizeMessages folds system/developer prompts into first user turn', () => {
  const req: ChatCompletionRequest = {
    messages: [
      { role: 'system', content: 'Be concise.' },
      { role: 'developer', content: 'Use TypeScript.' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Hello\n' },
          { type: 'text', text: 'world' },
        ],
      },
      { role: 'assistant', content: 'Hi' },
      { role: 'user', content: 'Again' },
    ],
  };
  const turns = normalizeMessages(req);
  assert.deepEqual(turns, [
    {
      role: 'user',
      content: 'System instructions:\nBe concise.\n\nUse TypeScript.\n\nHello\n\nworld',
    },
    { role: 'assistant', content: 'Hi' },
    { role: 'user', content: 'Again' },
  ]);
});

test('normalizeMessages rejects empty messages and unsupported tool role', () => {
  assert.throws(() => normalizeMessages({ messages: [] }), BadRequestError);
  assert.throws(
    () => normalizeMessages({ messages: [{ role: 'system', content: 'only system' }] }),
    BadRequestError,
  );
  assert.throws(
    () => normalizeMessages({ messages: [{ role: 'tool', content: 'x' }] }),
    BadRequestError,
  );
});
