import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffText } from '../src/adapters/gemini.js';
import { AsyncQueue, formatSseChunk, SSE_DONE } from '../src/core/sse.js';
import { Queue } from '../src/core/Queue.js';

test('diffText emits monotonic streaming deltas', () => {
  assert.equal(diffText('', 'Hello'), 'Hello');
  assert.equal(diffText('Hello', 'Hello world'), ' world');
  assert.equal(diffText('Hello world', 'Hello'), '');
  assert.equal(diffText('abcX', 'abcY'), 'Y');
});

test('formatSseChunk produces valid SSE framing', () => {
  const line = formatSseChunk({
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'phantom-gemini',
    choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }],
  });
  assert.ok(line.startsWith('data: '));
  assert.ok(line.endsWith('\n\n'));
  assert.equal(JSON.parse(line.slice(6)).choices[0].delta.content, 'hi');
  assert.equal(SSE_DONE, 'data: [DONE]\n\n');
});

test('AsyncQueue delivers items, closes, and propagates failures', async () => {
  const q = new AsyncQueue<number>();
  q.push(1);
  q.push(2);
  q.close();
  const collected: number[] = [];
  for await (const item of q) collected.push(item);
  assert.deepEqual(collected, [1, 2]);

  const failed = new AsyncQueue<number>();
  failed.fail(new Error('boom'));
  await assert.rejects(async () => {
    for await (const _ of failed) {
      // no-op
    }
  }, /boom/);
});

test('Queue serializes async tasks', async () => {
  const queue = new Queue();
  const order: string[] = [];
  const task = (label: string, ms: number) =>
    queue.run(async () => {
      order.push(`start:${label}`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`end:${label}`);
      return label;
    });
  const results = await Promise.all([task('a', 30), task('b', 5)]);
  assert.deepEqual(results, ['a', 'b']);
  assert.deepEqual(order, ['start:a', 'end:a', 'start:b', 'end:b']);
});
