import { randomUUID } from 'node:crypto';
import type { SiteAdapter } from '../adapters/types.js';
import type { BrowserManager } from '../browser/BrowserManager.js';
import { BadRequestError, PhantomError, UpstreamError } from '../errors.js';
import {
  messageText,
  type ChatCompletion,
  type ChatCompletionChunk,
  type ChatCompletionRequest,
  type NormalizedMessage,
} from '../types/openai.js';
import { Queue } from './Queue.js';
import { AsyncQueue, formatSseChunk, SSE_DONE } from './sse.js';
import { ThreadCache } from './ThreadCache.js';

export interface CompletionContext {
  adapter: SiteAdapter;
  browser: BrowserManager;
  queue: Queue;
  cache: ThreadCache;
  turnTimeoutMs: number;
}

export function resolveModel(requested?: string): string {
  const id = requested?.trim() || 'phantom-gemini';
  if (['phantom-gemini', 'gemini', 'default'].includes(id)) return 'phantom-gemini';
  throw new BadRequestError(
    `Unknown model '${id}'. Available models: ${['phantom-gemini'].join(', ')}.`,
  );
}

export function normalizeMessages(request: ChatCompletionRequest): NormalizedMessage[] {
  if (!Array.isArray(request.messages) || request.messages.length === 0) {
    throw new BadRequestError('`messages` must be a non-empty array.');
  }

  const systemParts: string[] = [];
  const turns: NormalizedMessage[] = [];

  for (const msg of request.messages) {
    if (msg.role === 'system' || msg.role === 'developer') {
      const text = messageText(msg.content).trim();
      if (text) systemParts.push(text);
      continue;
    }
    if (msg.role === 'tool') {
      throw new BadRequestError('Tool messages are not supported by the Gemini browser adapter.');
    }
    const text = messageText(msg.content).trim();
    if (msg.role === 'user' && !text) {
      throw new BadRequestError('User messages must not be empty.');
    }
    if (!text) continue;
    turns.push({ role: msg.role, content: text });
  }

  const firstUser = turns.findIndex((t) => t.role === 'user');
  if (firstUser === -1) throw new BadRequestError('At least one user message is required.');

  if (systemParts.length > 0) {
    const preamble = `System instructions:\n${systemParts.join('\n\n')}\n\n`;
    turns[firstUser] = {
      role: 'user',
      content: preamble + turns[firstUser].content,
    };
  }

  return turns;
}

async function runTurns(
  ctx: CompletionContext,
  messages: NormalizedMessage[],
  onFinalDelta?: (delta: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  try {
    return await ctx.queue.run(async () => {
      const match = ctx.cache.findBest(messages);
      // Exact repeat: serve the cached answer without touching the browser.
      if (match?.answer && match.matchedThroughIndex === messages.length - 1) {
        if (onFinalDelta) onFinalDelta(match.answer);
        return match.answer;
      }

      const page = await ctx.browser.assertReady();
      const remaining = match ? messages.slice(match.matchedThroughIndex + 1) : messages;
      let userTurns = remaining.filter((m) => m.role === 'user').map((m) => m.content);
      let threadUrl = match?.url;
      if (userTurns.length === 0) {
        threadUrl = undefined;
        userTurns = messages.filter((m) => m.role === 'user').map((m) => m.content);
      }
      await ctx.adapter.openThread(page, threadUrl);

      let finalText = '';
      for (let i = 0; i < userTurns.length; i += 1) {
        const isLast = i === userTurns.length - 1;
        const answer = await ctx.adapter.sendTurn(page, {
          text: userTurns[i],
          onDelta: isLast ? onFinalDelta : undefined,
          signal,
          timeoutMs: ctx.turnTimeoutMs,
        });
        if (isLast) finalText = answer;
      }

      const finalThreadUrl = ctx.adapter.threadUrl(page) ?? threadUrl;
      if (finalThreadUrl && finalText) ctx.cache.remember(messages, finalThreadUrl, finalText);
      return finalText;
    });
  } catch (err) {
    if (err instanceof PhantomError || (err instanceof DOMException && err.name === 'AbortError')) {
      throw err;
    }
    const summary = err instanceof Error ? err.message.split('\n')[0] : String(err);
    throw new UpstreamError(`Browser automation failed: ${summary}`);
  }
}

export async function createCompletion(
  request: ChatCompletionRequest,
  ctx: CompletionContext,
): Promise<ChatCompletion> {
  const model = resolveModel(request.model);
  const messages = normalizeMessages(request);
  const content = await runTurns(ctx, messages);

  return {
    id: `chatcmpl-${randomUUID().slice(0, 12)}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}

export async function* streamCompletion(
  request: ChatCompletionRequest,
  ctx: CompletionContext,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const model = resolveModel(request.model);
  const messages = normalizeMessages(request);
  const id = `chatcmpl-${randomUUID().slice(0, 12)}`;
  const created = Math.floor(Date.now() / 1000);
  const includeUsage = request.stream_options?.include_usage === true;
  const out = new AsyncQueue<string>();

  const chunk = (delta: ChatCompletionChunk['choices'][number]['delta'], finish_reason: ChatCompletionChunk['choices'][number]['finish_reason'] = null): string =>
    formatSseChunk({
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta, finish_reason }],
    });

  const work = (async () => {
    try {
      out.push(chunk({ role: 'assistant' }));
      await runTurns(ctx, messages, (delta) => {
        if (delta) out.push(chunk({ content: delta }));
      }, signal);
      out.push(chunk({}, 'stop'));
      if (includeUsage) {
        out.push(
          formatSseChunk({
            id,
            object: 'chat.completion.chunk',
            created,
            model,
            choices: [],
            usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          }),
        );
      }
      out.push(SSE_DONE);
      out.close();
    } catch (err) {
      out.fail(err);
    }
  })();

  try {
    for await (const piece of out) yield piece;
  } finally {
    await work.catch(() => {});
  }
}
