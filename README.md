# phantom-api

An OpenAI-compatible HTTP API backed by browser automation of **Gemini Web** (`gemini.google.com`). Instead of calling a paid API, it drives a logged-in Chromium session through Playwright, keeping memory usage low by reusing one persistent `chrome-headless-shell` instance.

> Unofficial bridge: subject to Google's Terms of Service and rate limits. Built for personal use / coding agents, not multi-tenant throughput.

## Requirements

- Node.js 22+
- Chromium from Playwright's cache (`~/.cache/ms-playwright/chromium_headless_shell-1248` and `chromium-1248`). Run `npx playwright install chromium` if missing.
- A Google account logged into Gemini Web (one-time manual login).

## Setup

```bash
npm install
cp .env.example .env   # optional; every setting has a default
npm run login          # opens headed Chrome; sign into Google/Gemini once
npm run dev            # starts the API on http://127.0.0.1:3000
```

On first start, a random API key is generated and saved to `data/api-key` (also printed to stdout). Set `PHANTOM_API_KEY` in `.env` to use a fixed key.

`npm run login` uses full Chrome with the same profile directory (`data/profile`); the cookies it saves are reused by the lighter headless shell at runtime.

## API

All `/v1/*` routes require `Authorization: Bearer <PHANTOM_API_KEY>`.

### `GET /v1/models`

```json
{ "object": "list", "data": [{ "id": "phantom-gemini", "object": "model", "created": 0, "owned_by": "gemini-web-browser" }] }
```

`phantom-gemini` (aliases `gemini`, `default`) is a virtual model ID — the active model is whatever is selected in your Gemini Web account.

### `POST /v1/chat/completions`

```bash
curl http://127.0.0.1:3000/v1/chat/completions \
  -H "Authorization: Bearer $PHANTOM_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{
    "model": "phantom-gemini",
    "messages": [
      {"role": "system", "content": "Be concise."},
      {"role": "user", "content": "Write a TypeScript hello world"}
    ]
  }'
```

- `stream: true` returns SSE `chat.completion.chunk` events ending with `data: [DONE]`.
- `temperature`, `max_tokens`, `top_p`, `n`, `stop` and penalties are accepted for SDK compatibility but ignored (the web UI doesn't expose them).
- `system`/`developer` messages are prepended to the first user turn.
- `usage` token counts are zero (the web UI doesn't report token usage).
- Works with standard OpenAI SDKs by pointing `baseURL` at `http://127.0.0.1:3000/v1` and `apiKey` at your key.

### `GET /healthz`

Reports browser launch state, Gemini session state (`ok`, `login`, `blocked`, `idle`), current URL, and queue depth.

## How it works

1. **One persistent browser**: `launchPersistentContext` with `chrome-headless-shell` plus low-end flags (`--disable-gpu`, `--disable-dev-shm-usage`, etc.) and image/font/media request blocking.
2. **Serialized queue**: one request at a time, since a single Gemini account can't generate concurrently.
3. **Thread cache**: hashes each user-ending prefix of the `messages` array and maps it to the Gemini `/app/<id>` URL (plus the final answer) in `data/threads.json`. Follow-up requests resume the longest matching thread and submit only new user turns, so long coding-agent conversations don't replay every earlier response; exact repeats are served from the cache immediately.
4. **Streaming & code**: polls the assistant DOM container and emits incremental prefix diffs as SSE deltas; completion is detected via Gemini's action footer / stop button plus text stability. Gemini code blocks are converted to fenced Markdown (with language), and thinking blocks/UI chrome are excluded.
5. **Abort on disconnect**: cancelling the HTTP request stops generation in the browser.

## Configuration (`.env`)

| Variable | Default | Purpose |
|---|---|---|
| `PHANTOM_API_KEY` | generated in `data/api-key` | Bearer token for clients |
| `HOST` | `127.0.0.1` | Bind address |
| `PORT` | `3000` | HTTP port |
| `HEADLESS` | `false` if `DISPLAY` set, else `true` | Run Chromium headless |
| `DATA_DIR` | `./data` | Browser profile, thread cache, generated key |
| `TURN_TIMEOUT_MS` | `180000` | Per-response timeout |
| `MAX_CACHED_THREADS` | `200` | Thread cache size |

## Troubleshooting

- **`502 not_logged_in`** — stop the running API first (the Chromium profile is locked while in use), then run `npm run login` again and restart the API; Google may have expired the session.
- **`502 browser_blocked`** — Google showed a bot/sorry page. Try `HEADLESS=false`, avoid VPNs, and re-run `npm run login`.
- **`429 rate_limited`** — Gemini Web usage limit reached; wait and retry.
- **Gemini UI changed** — all selectors live in `src/adapters/selectors.ts`; fix them there.
- **`npm run smoke`** — exercises login check + a single live send/stream against your profile.
- **`npm test`** — unit tests for message normalization, thread cache, queue, and SSE formatting.
