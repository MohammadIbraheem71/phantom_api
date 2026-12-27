import { GeminiAdapter } from '../src/adapters/gemini.js';
import { BrowserManager } from '../src/browser/BrowserManager.js';
import { loadConfig } from '../src/config.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const adapter = new GeminiAdapter();
  const browser = new BrowserManager(config, adapter);

  try {
    const page = await browser.assertReady();
    console.log('[smoke] session ready, opening a fresh chat...');
    await adapter.openThread(page);
    console.log('[smoke] sending prompt...');
    let streamed = '';
    const answer = await adapter.sendTurn(page, {
      text: 'Reply with exactly: PHANTOM_OK',
      timeoutMs: config.turnTimeoutMs,
      onDelta: (delta) => {
        streamed += delta;
      },
    });
    console.log('[smoke] answer:', JSON.stringify(answer));
    console.log('[smoke] streamed chars:', streamed.length);
    if (!answer.toUpperCase().includes('PHANTOM_OK')) {
      throw new Error('Unexpected smoke response.');
    }
    console.log('[smoke] OK');
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('[smoke] failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
