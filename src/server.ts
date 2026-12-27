import { timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { SiteAdapter } from './adapters/types.js';
import type { BrowserManager } from './browser/BrowserManager.js';
import type { Config } from './config.js';
import { createCompletion, streamCompletion, type CompletionContext } from './core/completions.js';
import { Queue } from './core/Queue.js';
import { ThreadCache } from './core/ThreadCache.js';
import { AuthError, BadRequestError, PhantomError } from './errors.js';
import type { ChatCompletionRequest } from './types/openai.js';

export interface ServerDeps {
  config: Config;
  adapter: SiteAdapter;
  browser: BrowserManager;
}

export interface PhantomServer {
  app: FastifyInstance;
  ctx: CompletionContext;
}

function keyMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createServer(deps: ServerDeps): PhantomServer {
  const { config, adapter, browser } = deps;
  const app = Fastify({ logger: false, bodyLimit: 2 * 1024 * 1024 });
  const queue = new Queue();
  const cache = new ThreadCache(config.threadsFile, config.maxCachedThreads);
  const ctx: CompletionContext = {
    adapter,
    browser,
    queue,
    cache,
    turnTimeoutMs: config.turnTimeoutMs,
  };

  app.addHook('onRequest', async (request: FastifyRequest) => {
    if (!request.url.startsWith('/v1/')) return;
    const header = request.headers.authorization ?? '';
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token || !keyMatches(token, config.apiKey)) {
      throw new AuthError();
    }
  });

  app.get('/healthz', async () => {
    const status = await browser.status();
    return {
      status: status.session === 'ok' ? 'ok' : status.session === 'not_launched' ? 'idle' : 'degraded',
      session: status.session,
      browserLaunched: status.launched,
      url: status.url,
      queue: queue.stats(),
      model: adapter.models[0]?.id,
    };
  });

  app.get('/v1/models', async () => ({
    object: 'list',
    data: adapter.models,
  }));

  app.post('/v1/chat/completions', async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as ChatCompletionRequest | null;
    if (!body || typeof body !== 'object' || !Array.isArray(body.messages)) {
      throw new BadRequestError('Request body must include a `messages` array.');
    }

    if (body.stream === true) {
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const abort = new AbortController();
      let finished = false;
      reply.raw.on('close', () => {
        if (!finished) abort.abort();
      });
      try {
        for await (const piece of streamCompletion(body, ctx, abort.signal)) {
          if (!reply.raw.writableEnded) reply.raw.write(piece);
        }
      } catch (err) {
        if (!reply.raw.writableEnded) {
          const payload = errorPayload(err);
          reply.raw.write(`data: ${JSON.stringify({ error: payload.error })}\n\ndata: [DONE]\n\n`);
        }
      } finally {
        finished = true;
        if (!reply.raw.writableEnded) reply.raw.end();
      }
      return reply;
    }

    return createCompletion(body, ctx);
  });

  app.setErrorHandler((err, _request, reply) => {
    const payload = errorPayload(err);
    if (!(err instanceof PhantomError)) {
      console.error('[phantom-api] unexpected error:', err);
    }
    return reply.code(payload.statusCode).send(payload);
  });

  return { app, ctx };
}

function errorPayload(err: unknown): {
  statusCode: number;
  error: {
    message: string;
    type: string;
    code: string;
    hint?: string;
  };
} {
  if (err instanceof PhantomError) {
    return {
      statusCode: err.statusCode,
      error: {
        message: err.message,
        type: 'phantom_error',
        code: err.code,
        ...(err.hint ? { hint: err.hint } : {}),
      },
    };
  }
  if (err instanceof DOMException && err.name === 'AbortError') {
    return {
      statusCode: 499,
      error: { message: 'Request cancelled.', type: 'phantom_error', code: 'cancelled' },
    };
  }
  const message = err instanceof Error ? err.message : String(err);
  return {
    statusCode: 500,
    error: { message: `Internal error: ${message}`, type: 'internal_error', code: 'internal_error' },
  };
}
