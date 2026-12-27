import { GeminiAdapter } from './adapters/gemini.js';
import { BrowserManager } from './browser/BrowserManager.js';
import { loadConfig } from './config.js';
import { createServer } from './server.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const adapter = new GeminiAdapter();
  const browser = new BrowserManager(config, adapter);
  const { app } = createServer({ config, adapter, browser });

  const shutdown = async (signal: string) => {
    console.log(`[phantom-api] received ${signal}, shutting down...`);
    await app.close().catch(() => {});
    await browser.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ host: config.host, port: config.port });
  console.log(`[phantom-api] listening on http://${config.host}:${config.port}`);
  console.log(`[phantom-api] model: ${adapter.models[0]?.id}, headless: ${config.headless}`);
  console.log(`[phantom-api] API key: ${config.apiKey}`);
  console.log('[phantom-api] first run? execute `npm run login` to sign into Gemini Web.');
}

main().catch((err) => {
  console.error('[phantom-api] fatal:', err);
  process.exit(1);
});
