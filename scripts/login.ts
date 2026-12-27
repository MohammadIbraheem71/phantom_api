import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { GeminiAdapter } from '../src/adapters/gemini.js';
import { loadConfig } from '../src/config.js';

const LOGIN_TIMEOUT_MS = 10 * 60_000;

async function main(): Promise<void> {
  const config = loadConfig();
  const adapter = new GeminiAdapter();
  const executablePath = chromium.executablePath();
  if (!existsSync(executablePath)) {
    throw new Error(`Chromium not found at ${executablePath}. Run \`npx playwright install chromium\`.`);
  }

  console.log('[login] Opening a headed browser with persistent profile:', config.profileDir);
  console.log('[login] Sign in to Google/Gemini in the window that opens. This script will detect when you are ready.');

  const context = await chromium.launchPersistentContext(config.profileDir, {
    executablePath,
    headless: false,
    args: ['--no-first-run', '--no-default-browser-check', '--disable-blink-features=AutomationControlled'],
    viewport: { width: 1366, height: 900 },
    locale: 'en-US',
  });

  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    console.log('\n[login] Saving browser profile...');
    await context.close().catch(() => {});
  };
  process.on('SIGINT', () => void close().then(() => process.exit(0)));
  process.on('SIGTERM', () => void close().then(() => process.exit(0)));

  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto('https://gemini.google.com/app', { waitUntil: 'domcontentloaded' });

  const deadline = Date.now() + LOGIN_TIMEOUT_MS;
  let ready = false;
  let consecutiveOk = 0;
  while (Date.now() < deadline && !closing) {
    const state = await adapter.checkSession(page).catch(() => 'closed' as const);
    if (state === 'ok') {
      consecutiveOk += 1;
      if (consecutiveOk >= 3) {
        ready = true;
        break;
      }
    } else {
      consecutiveOk = 0;
      if (state === 'closed') break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }

  if (ready) {
    console.log('[login] Gemini is logged in. Closing the browser to save cookies to disk.');
  } else {
    console.warn('[login] Did not detect an active Gemini session within the timeout (or browser closed).');
  }
  await close();
  if (!ready) process.exitCode = 1;
}

main().catch((err) => {
  console.error('[login] failed:', err);
  process.exit(1);
});
