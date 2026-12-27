import { existsSync } from 'node:fs';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import { cachedChromiumPath, REALISTIC_UA, type Config } from '../config.js';
import {
  BrowserBlockedError,
  BrowserUnavailableError,
  NotLoggedInError,
} from '../errors.js';
import type { SiteAdapter } from '../adapters/types.js';

const LOW_END_ARGS = [
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--disable-background-networking',
  '--disable-extensions',
  '--disable-component-update',
  '--disable-blink-features=AutomationControlled',
  '--no-first-run',
  '--no-default-browser-check',
  '--renderer-process-limit=2',
];

export class BrowserManager {
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private starting: Promise<Page> | null = null;

  constructor(
    private readonly config: Config,
    private readonly adapter: SiteAdapter,
  ) {}

  async ensurePage(): Promise<Page> {
    if (this.page && !this.page.isClosed()) return this.page;
    if (this.starting) return this.starting;

    this.starting = this.start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async start(): Promise<Page> {
    const executablePath = cachedChromiumPath(this.config.headless) ?? chromium.executablePath();
    if (!existsSync(executablePath)) {
      throw new BrowserUnavailableError(
        `Chromium binary not found at ${executablePath}. Run \`npx playwright install chromium\`.`,
      );
    }

    try {
      this.context = await chromium.launchPersistentContext(this.config.profileDir, {
        executablePath,
        headless: this.config.headless,
        args: LOW_END_ARGS,
        viewport: { width: 1366, height: 900 },
        locale: 'en-US',
        userAgent: REALISTIC_UA,
      });

      // Keep the UI light: skip heavy raster images and media, but allow SVG/fonts
      // since Gemini's Angular UI depends on them to render its composer.
      await this.context.route(/\.(png|jpe?g|gif|webp|avif|mp4|webm|mp3)(\?|$)/i, (route) => {
        void route.abort();
      });

      const page = this.context.pages()[0] ?? (await this.context.newPage());
      this.page = page;
      page.setDefaultTimeout(30_000);
      // Ensure the page is settled on Gemini before session checks (cold profiles start on about:blank).
      await page
        .goto('https://gemini.google.com/app', { waitUntil: 'domcontentloaded', timeout: 45_000 })
        .catch(() => {});
      await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
      let consecutiveOk = 0;
      for (let i = 0; i < 24; i += 1) {
        const state = await this.adapter.checkSession(page).catch(() => 'error');
        if (state === 'blocked') break;
        consecutiveOk = state === 'ok' ? consecutiveOk + 1 : 0;
        if (consecutiveOk >= 3) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      return page;
    } catch (err) {
      await this.close().catch(() => {});
      throw new BrowserUnavailableError(
        `Failed to launch Chromium: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async checkSession(): Promise<'ok' | 'login' | 'blocked'> {
    const page = await this.ensurePage();
    return this.adapter.checkSession(page);
  }

  async assertReady(): Promise<Page> {
    const page = await this.ensurePage();
    const state = await this.adapter.checkSession(page);
    if (state === 'blocked') {
      throw new BrowserBlockedError();
    }
    if (state === 'login') {
      throw new NotLoggedInError();
    }
    return page;
  }

  async status(): Promise<{
    launched: boolean;
    session: 'ok' | 'login' | 'blocked' | 'error' | 'not_launched';
    url: string | null;
  }> {
    if (!this.context || !this.page || this.page.isClosed()) {
      return { launched: false, session: 'not_launched', url: null };
    }
    try {
      const state = await this.adapter.checkSession(this.page);
      return { launched: true, session: state, url: this.page.url() };
    } catch {
      return { launched: true, session: 'error', url: this.page.url() };
    }
  }

  async stop(): Promise<void> {
    if (this.page && !this.page.isClosed()) {
      await this.adapter.stop(this.page).catch(() => {});
    }
  }

  async close(): Promise<void> {
    try {
      await this.context?.close();
    } finally {
      this.context = null;
      this.page = null;
    }
  }
}
