import { loadConfig } from '../src/config.js';

const config = loadConfig();
const base = `http://${config.host === '0.0.0.0' ? '127.0.0.1' : config.host}:${config.port}`;
const loops = Number.parseInt(process.env.SOAK_LOOPS ?? '3', 10);

interface Result {
  name: string;
  ok: boolean;
  ms: number;
  detail?: string;
}

const results: Result[] = [];

async function timed<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const start = Date.now();
  try {
    const value = await fn();
    results.push({ name, ok: true, ms: Date.now() - start });
    return value;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ name, ok: false, ms: Date.now() - start, detail: msg });
    console.error(`  FAIL ${name}: ${msg}`);
    throw err;
  }
}

function headers(json = true): Record<string, string> {
  return {
    Authorization: `Bearer ${config.apiKey}`,
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  };
}

async function postChat(body: unknown): Promise<Response> {
  return fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(body),
  });
}

async function checkJson(res: Response): Promise<any> {
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 400)}`);
  const data = JSON.parse(text);
  if (data.object !== 'chat.completion') throw new Error(`unexpected object: ${data.object}`);
  if (!data.choices?.[0]?.message?.content) throw new Error('missing choices[0].message.content');
  return data;
}

async function checkSse(res: Response): Promise<string> {
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 400)}`);
  const lines = text.split('\n').filter((l) => l.startsWith('data: '));
  if (lines.length === 0) throw new Error('no SSE data lines');
  if (lines[lines.length - 1] !== 'data: [DONE]') throw new Error('missing [DONE] terminator');

  let content = '';
  let sawRole = false;
  let sawFinish = false;
  for (const line of lines.slice(0, -1)) {
    const chunk = JSON.parse(line.slice(6));
    if (chunk.error) throw new Error(`SSE error frame: ${JSON.stringify(chunk.error)}`);
    if (chunk.object !== 'chat.completion.chunk') throw new Error(`unexpected chunk object: ${chunk.object}`);
    if (chunk.choices?.[0]?.delta?.role === 'assistant') sawRole = true;
    content += chunk.choices?.[0]?.delta?.content ?? '';
    if (chunk.choices?.[0]?.finish_reason === 'stop') sawFinish = true;
  }
  if (!sawRole) throw new Error('missing role delta');
  if (!content.trim()) throw new Error('empty streamed content');
  if (!sawFinish) throw new Error('missing finish_reason: stop');
  return content;
}

async function main(): Promise<void> {
  console.log(`[soak] target=${base} loops=${loops}`);

  for (let i = 1; i <= loops; i += 1) {
    console.log(`\n--- loop ${i}/${loops} ---`);

    await timed(`loop${i}.healthz`, async () => {
      const res = await fetch(`${base}/healthz`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (body.session !== 'ok') throw new Error(`session=${body.session}`);
      return body;
    });

    await timed(`loop${i}.models`, async () => {
      const res = await fetch(`${base}/v1/models`, { headers: headers(false) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      if (body.data?.[0]?.id !== 'phantom-gemini') throw new Error('missing phantom-gemini model');
      return body;
    });

    await timed(`loop${i}.auth_401`, async () => {
      const res = await fetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
      });
      if (res.status !== 401) throw new Error(`expected 401, got ${res.status}`);
    });

    await timed(`loop${i}.bad_model_400`, async () => {
      const res = await postChat({ model: 'nonexistent', messages: [{ role: 'user', content: 'hi' }] });
      if (res.status !== 400) throw new Error(`expected 400, got ${res.status}`);
    });

    await timed(`loop${i}.empty_messages_400`, async () => {
      const res = await postChat({ messages: [] });
      if (res.status !== 400) throw new Error(`expected 400, got ${res.status}`);
    });

    const prompt = `Reply with exactly: LOOP_${i}_NONSTREAM`;
    const nonStream = await timed(`loop${i}.nonstream`, async () => {
      const res = await postChat({ messages: [{ role: 'user', content: prompt }] });
      return checkJson(res);
    });
    console.log(`  nonstream: ${nonStream.choices[0].message.content}`);

    // Exact repeat: served from answer cache.
    const repeat = await timed(`loop${i}.cache_repeat`, async () => {
      const res = await postChat({ messages: [{ role: 'user', content: prompt }] });
      return checkJson(res);
    });
    if (repeat.choices[0].message.content !== nonStream.choices[0].message.content) {
      throw new Error('cached repeat differs from original answer');
    }

    const streamPrompt = `List ${i} short words, one per line.`;
    const streamed = await timed(`loop${i}.stream`, async () => {
      const res = await postChat({ stream: true, messages: [{ role: 'user', content: streamPrompt }] });
      return checkSse(res);
    });
    console.log(`  stream: ${JSON.stringify(streamed)}`);

    const followup = await timed(`loop${i}.followup`, async () => {
      const res = await postChat({
        messages: [
          { role: 'user', content: streamPrompt },
          { role: 'assistant', content: streamed },
          { role: 'user', content: `Reply with exactly: LOOP_${i}_FOLLOWUP` },
        ],
      });
      return checkJson(res);
    });
    console.log(`  followup: ${followup.choices[0].message.content}`);

    await timed(`loop${i}.system_and_code`, async () => {
      const res = await postChat({
        messages: [
          { role: 'system', content: 'Reply with a fenced code block only.' },
          { role: 'user', content: `Write a Python function returning the square of x, with a comment mentioning loop ${i}.` },
        ],
      });
      const body = await checkJson(res);
      const text = body.choices[0].message.content as string;
      if (!text.includes('```python')) throw new Error(`missing fenced python code: ${text.slice(0, 200)}`);
      return text;
    });

    await timed(`loop${i}.concurrency_3`, async () => {
      const responses = await Promise.all(
        [1, 2, 3].map((n) =>
          postChat({
            messages: [{ role: 'user', content: `Reply with exactly: PAR_${i}_${n}` }],
          }).then((res) => checkJson(res)),
        ),
      );
      for (let n = 0; n < 3; n += 1) {
        if (!responses[n].choices[0].message.content.includes(`PAR_${i}_${n + 1}`)) {
          throw new Error(`bad parallel response ${n + 1}: ${responses[n].choices[0].message.content}`);
        }
      }
      return responses;
    });

    await timed(`loop${i}.abort_stream`, async () => {
      const controller = new AbortController();
      const res = await postChat({
        stream: true,
        messages: [{ role: 'user', content: 'Write a detailed 200-word explanation of TCP congestion control.' }],
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let aborted = false;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        if (buffer.includes('"content":') && !aborted) {
          controller.abort();
          aborted = true;
          break;
        }
      }
      await reader.cancel().catch(() => {});
      // Verify browser still works after cancellation.
      const after = await postChat({ messages: [{ role: 'user', content: `Reply with exactly: RECOVERED_${i}` }] });
      const body = await checkJson(after);
      if (!body.choices[0].message.content.includes(`RECOVERED_${i}`)) {
        throw new Error(`post-abort recovery failed: ${body.choices[0].message.content}`);
      }
      return { aborted, recovery: body.choices[0].message.content };
    });
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n[soak] total=${results.length} passed=${results.length - failed.length} failed=${failed.length}`);
  if (failed.length > 0) {
    console.error('[soak] failures:', failed.map((f) => `${f.name}: ${f.detail}`).join('\n  '));
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[soak] aborted:', err);
  process.exitCode = 1;
});
