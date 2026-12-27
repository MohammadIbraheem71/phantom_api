import { type Page } from 'playwright-core';
import {
  BrowserBlockedError,
  RateLimitError,
  TurnTimeoutError,
  UpstreamError,
  type PhantomError,
} from '../errors.js';
import type { ModelInfo } from '../types/openai.js';
import { GEMINI_SELECTORS, joinSelectors } from './selectors.js';
import type { SessionState, SiteAdapter, TurnOptions } from './types.js';

const NEW_CHAT_URL = 'https://gemini.google.com/app';
const INPUT_VISIBLE = GEMINI_SELECTORS.input.map((s) => `${s}:visible`).join(', ');
const RESPONSE_TURN_VISIBLE = GEMINI_SELECTORS.responseTurn
  .map((s) => `${s}:visible`)
  .join(', ');
const STOP_VISIBLE = GEMINI_SELECTORS.stopButton.map((s) => `${s}:visible`).join(', ');
const SEND_VISIBLE = GEMINI_SELECTORS.sendButton.map((s) => `${s}:visible`).join(', ');
const COMPLETE_VISIBLE = GEMINI_SELECTORS.responseComplete
  .map((s) => `${s}:visible`)
  .join(', ');
const CONTINUE_VISIBLE = GEMINI_SELECTORS.continueButton
  .map((s) => `${s}:visible`)
  .join(', ');

const RATE_LIMIT_MARKERS = [
  /you'?ve reached your (?:daily )?limit/i,
  /usage limit/i,
  /too many requests/i,
  /rate limit/i,
  /(?:daily|message|prompt) (?:quota|limit)/i,
];
const ERROR_MARKERS = [
  /something went wrong/i,
  /encountered an error/i,
  /could you try again/i,
  /try again later/i,
  /unable to generate/i,
  /response was interrupted/i,
];
const BLOCK_MARKERS = [
  /unusual traffic/i,
  /our systems have detected/i,
  /sorry, you have been blocked/i,
];
const POLL_MS = 120;
const STABLE_MS = 2200;
const MAX_CONTINUES = 3;

interface PageProbe {
  text: string;
  complete: boolean;
  hasContinue: boolean;
  errorBanner: string | null;
}

export class GeminiAdapter implements SiteAdapter {
  readonly id = 'gemini-web';
  readonly models: readonly ModelInfo[] = [
    { id: 'phantom-gemini', object: 'model', created: 0, owned_by: 'gemini-web-browser' },
  ];

  async checkSession(page: Page): Promise<SessionState> {
    const url = page.url();
    if (!url || url === 'about:blank' || /\/sorry\/|accounts\.google\.com\/ServiceLogin/i.test(url)) {
      return 'login';
    }

    const hasGoogleAuth = await page
      .context()
      .cookies('https://gemini.google.com')
      .then((cookies) =>
        cookies.some((c) =>
          ['__Secure-1PSID', '__Secure-3PSID', 'SID'].includes(c.name) && Boolean(c.value),
        ),
      )
      .catch(() => false);

    try {
      const probe = (await page.evaluate(`(() => {
        const blockMarkers = ${JSON.stringify(BLOCK_MARKERS.map((r) => r.source))};
        const signInSelectors = ${JSON.stringify([...GEMINI_SELECTORS.signInMarker])};
        const hasGoogleAuth = ${hasGoogleAuth ? 'true' : 'false'};
        const title = document.title || '';
        const bodyStart = (document.body?.innerText ?? '').slice(0, 600);
        if (blockMarkers.some((m) => new RegExp(m, 'i').test(title) || new RegExp(m, 'i').test(bodyStart))) {
          return 'blocked';
        }
        const isVisible = (el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        const signIn =
          signInSelectors.some((sel) => document.querySelector(sel) !== null) ||
          [...document.querySelectorAll('a, button')].some(
            (el) => isVisible(el) && /^(sign in|sign in to save activity|log in)$/i.test((el.textContent ?? '').trim()),
          );
        // When Google auth cookies exist, transient "Sign in" chrome during SPA
        // re-render is not a real logout; fall through to the editor check.
        if (signIn && !hasGoogleAuth) return 'login';
        const hasEditor = [...document.querySelectorAll('[contenteditable="true"]')].some(
          (el) => el.getBoundingClientRect().width > 0,
        );
        if (!hasEditor) return null;
        const avatar = document.querySelector(
          'img[alt="profile picture"], img[aria-label*="profile" i], [data-test-id="account-avatar"]',
        );
        const realAvatar =
          avatar !== null && !/default-user|gstatic\\.com/.test(avatar.getAttribute('src') || '');
        const accountMenu =
          document.querySelector(
            'button[aria-label*="Google Account" i], [data-test-id="account-menu"], a[href*="myaccount.google.com"]',
          ) !== null;
        const activeThread = /^https:\\/\\/gemini\\.google\\.com\\/app\\/[^/?#]+/.test(location.href);
        return realAvatar || accountMenu || activeThread ? 'ok' : 'login';
      })()`)) as 'blocked' | 'login' | 'ok' | null;
      if (probe === 'blocked' || probe === 'login') return probe;
    } catch (err) {
      if (err instanceof Error && /Target closed|browser has been closed/i.test(err.message)) {
        throw err;
      }
    }

    try {
      if (await page.locator(INPUT_VISIBLE).first().isVisible({ timeout: 2500 })) return 'ok';
    } catch {
      // fall through
    }

    return url.includes('gemini.google.com') ? 'login' : 'blocked';
  }

  async openThread(page: Page, url?: string): Promise<void> {
    const target = url && /^https:\/\/gemini\.google\.com\/app\//.test(url) ? url : NEW_CHAT_URL;
    const current = page.url();
    if (
      current === target ||
      (target === NEW_CHAT_URL && /^https:\/\/gemini\.google\.com\/app\/?$/.test(current))
    ) {
      await this.dismissConsent(page);
      return;
    }

    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    const state = await this.waitForSettled(page);
    if (state === 'blocked') throw new BrowserBlockedError();
    if (state === 'login') {
      throw new UpstreamError('Gemini asked for sign-in while opening a cached thread.');
    }
    await this.dismissConsent(page);
    await this.dismissOverlays(page);
    await page.locator(INPUT_VISIBLE).first().waitFor({ state: 'visible', timeout: 20_000 });
  }

  private async waitForSettled(page: Page): Promise<SessionState> {
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    for (let i = 0; i < 20; i += 1) {
      const state = await this.checkSession(page);
      if (state === 'ok' || state === 'blocked') return state;
      await sleep(500);
    }
    return 'login';
  }

  async sendTurn(page: Page, opts: TurnOptions): Promise<string> {
    let emitted = false;
    const tracked: TurnOptions = {
      ...opts,
      onDelta: opts.onDelta
        ? (delta) => {
            emitted = true;
            opts.onDelta?.(delta);
          }
        : undefined,
    };
    try {
      return await this.sendTurnOnce(page, tracked);
    } catch (err) {
      if (
        !emitted &&
        err instanceof UpstreamError &&
        /finished without producing an answer|asked for sign-in/i.test(err.message) &&
        (await this.recoverPage(page))
      ) {
        return this.sendTurnOnce(page, tracked);
      }
      throw err;
    }
  }

  /** Recover from a transient SPA glitch or sign-in interstitial by reloading a fresh chat. */
  private async recoverPage(page: Page): Promise<boolean> {
    await page.goto(NEW_CHAT_URL, { waitUntil: 'domcontentloaded', timeout: 45_000 }).catch(() => {});
    if ((await this.waitForSettled(page)) !== 'ok') return false;
    await this.dismissConsent(page);
    await this.dismissOverlays(page);
    return page.locator(INPUT_VISIBLE).first().isVisible({ timeout: 5000 }).catch(() => false);
  }

  private async sendTurnOnce(page: Page, opts: TurnOptions): Promise<string> {
    const { text, onDelta, signal, timeoutMs } = opts;
    const deadline = Date.now() + timeoutMs;

    if (await page.locator(STOP_VISIBLE).first().isVisible({ timeout: 500 }).catch(() => false)) {
      await this.stop(page);
    }
    await this.dismissOverlays(page);

    // Angular recreates response nodes on re-render, so DOM marker attributes are
    // unreliable. Remember how many response turns existed before submission; the
    // new answer is always the turn at that 0-based index.
    const activeTurnIndex = await this.visibleTurnCount(page);
    const input = page.locator(INPUT_VISIBLE).first();
    await input.waitFor({ state: 'visible', timeout: 20_000 });
    await input.focus();
    await page.keyboard.press('ControlOrMeta+A');
    // Quill/Angular ignores direct DOM text mutation; CDP insertText triggers its input handlers.
    await page.keyboard.insertText(text);

    const send = page.locator(SEND_VISIBLE).first();
    if (await send.isVisible({ timeout: 3000 }).catch(() => false)) {
      await send.click();
    } else {
      await page.keyboard.press('Enter');
    }

    let previousText = '';
    let streamedChars = 0;
    let lastChangeAt = Date.now();
    let stopSeenAt: number | null = null;
    let emptySince: number | null = null;
    let continues = 0;

    while (Date.now() < deadline) {
      if (signal?.aborted) {
        await this.stop(page);
        throw new DOMException('Aborted', 'AbortError');
      }
      await sleep(POLL_MS);

      const generating = await page
        .locator(STOP_VISIBLE)
        .first()
        .isVisible({ timeout: 200 })
        .catch(() => false);
      if (generating) stopSeenAt = Date.now();

      const probe = await this.probe(page, activeTurnIndex);
      const currentText = probe.text;

      if (currentText && currentText !== previousText) {
        lastChangeAt = Date.now();
        const delta = diffText(previousText, currentText);
        if (delta) {
          streamedChars += delta.length;
          if (onDelta) onDelta(delta);
        }
        previousText = currentText;
        emptySince = null;
      } else if (!currentText) {
        emptySince ??= Date.now();
      }

      const earlyError = this.classifyError(
        currentText,
        probe.errorBanner,
        streamedChars,
      );
      if (earlyError) {
        await this.stop(page);
        throw earlyError;
      }

      if (probe.hasContinue && !generating && continues < MAX_CONTINUES) {
        const continueBtn = page.locator(CONTINUE_VISIBLE).first();
        if (await continueBtn.isVisible({ timeout: 200 }).catch(() => false)) {
          continues += 1;
          lastChangeAt = Date.now();
          stopSeenAt = null;
          await continueBtn.click();
          continue;
        }
      }

      if (!generating && currentText) {
        const stableFor = Date.now() - lastChangeAt;
        const stoppedFor = stopSeenAt === null ? stableFor : Date.now() - stopSeenAt;
        if (probe.complete || (stoppedFor >= STABLE_MS && stableFor >= STABLE_MS)) {
          return currentText;
        }
      }

      if (!generating && !currentText && emptySince !== null && Date.now() - emptySince > 6000) {
        throw new UpstreamError('Gemini finished without producing an answer.');
      }
    }

    await this.stop(page);
    throw new TurnTimeoutError(timeoutMs);
  }

  async stop(page: Page): Promise<void> {
    const stop = page.locator(STOP_VISIBLE).first();
    if (await stop.isVisible({ timeout: 500 }).catch(() => false)) {
      await stop.click({ timeout: 1500 }).catch(() => {});
    }
  }

  threadUrl(page: Page): string | undefined {
    const url = page.url();
    return /^https:\/\/gemini\.google\.com\/app\/[^/?#]+/.test(url) ? url : undefined;
  }

  private async markExistingTurns(page: Page): Promise<void> {
    const selector = joinSelectors(GEMINI_SELECTORS.responseTurn);
    await page.evaluate(
      `(() => {
        for (const el of document.querySelectorAll(${JSON.stringify(selector)})) {
          el.setAttribute(${JSON.stringify(SEEN_ATTR)}, '1');
        }
      })()`,
    );
  }

  private async dismissConsent(page: Page): Promise<void> {
    for (const name of ['Accept all', 'Got it', 'I agree']) {
      const button = page.getByRole('button', { name, exact: true }).first();
      if (await button.isVisible({ timeout: 400 }).catch(() => false)) {
        await button.click({ timeout: 1500 }).catch(() => {});
      }
    }
  }

  /** Dismiss Angular Material modal overlays (prompts, upsells, consent) that block the composer. */
  private async dismissOverlays(page: Page): Promise<void> {
    for (let i = 0; i < 4; i += 1) {
      const backdrop = page.locator('.cdk-overlay-backdrop-showing').first();
      if (!(await backdrop.isVisible({ timeout: 500 }).catch(() => false))) return;

      const pane = page.locator('.cdk-overlay-pane').last();
      const dismiss = pane
        .getByRole('button', {
          name: /^(close|dismiss|not now|got it|accept all|ok|continue|maybe later|skip)$/i,
        })
        .first();
      if (await dismiss.isVisible({ timeout: 400 }).catch(() => false)) {
        await dismiss.click({ timeout: 1500 }).catch(() => {});
      } else {
        await page.keyboard.press('Escape').catch(() => {});
        await backdrop.click({ position: { x: 5, y: 5 }, timeout: 1500 }).catch(() => {});
      }
      await sleep(300);
    }
  }

  private async probe(page: Page): Promise<PageProbe> {
    const args = {
      turnSel: joinSelectors(GEMINI_SELECTORS.responseTurn),
      completeSel: joinSelectors(GEMINI_SELECTORS.responseComplete),
      continueSel: joinSelectors(GEMINI_SELECTORS.continueButton),
      textSels: [...GEMINI_SELECTORS.responseText],
      ignoredSel: joinSelectors(GEMINI_SELECTORS.ignoredInAnswer),
      seenAttr: SEEN_ATTR,
    };
    // Passed as a raw JS string so tsx/esbuild never injects helpers like __name into page context.
    return (await page.evaluate(`((args) => {
      const visible = (el) => {
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
      };
      const allTurns = [...document.querySelectorAll(args.turnSel)].filter(visible);
      const fresh = allTurns.filter((el) => el.getAttribute(args.seenAttr) !== '1');
      const turn = fresh.length > 0 ? fresh[fresh.length - 1] : allTurns[allTurns.length - 1];
      const readBanner = () => {
        const nodes = [
          ...document.querySelectorAll('[role="alert"], .error-message, mat-mdc-snack-bar-label'),
        ].filter(visible);
        for (const node of nodes) {
          const text = (node.textContent ?? '').trim();
          if (text) return text.slice(0, 300);
        }
        return null;
      };
      if (!turn) {
        return { text: '', complete: false, hasContinue: false, errorBanner: readBanner() };
      }

      const container =
        args.textSels
          .flatMap((sel) => [...turn.querySelectorAll(sel)])
          .find(visible) ?? turn;

      const isIgnored = (el) =>
        el !== null && el !== container && el.closest(args.ignoredSel) !== null;

      const blocks = new Set(['P', 'DIV', 'LI', 'PRE', 'H1', 'H2', 'H3', 'H4', 'TR', 'BLOCKQUOTE']);
      let out = '';
      const walk = (node) => {
        if (node.nodeType === Node.TEXT_NODE) {
          if (!isIgnored(node.parentElement)) out += node.nodeValue ?? '';
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        const el = node;
        if (isIgnored(el)) return;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return;
        const tag = el.tagName;
        if (tag === 'BR') {
          out += '\\n';
          return;
        }
        const isPre = tag === 'PRE';
        if (isPre) {
          const code = el.querySelector('code');
          const lang = code?.getAttribute('data-code-language') || '';
          if (out && !out.endsWith('\\n')) out += '\\n';
          const fence = String.fromCharCode(96).repeat(3);
          out += '\\n' + fence + lang + '\\n';
          for (const child of el.childNodes) walk(child);
          if (!out.endsWith('\\n')) out += '\\n';
          out += fence + '\\n';
          return;
        }
        if (blocks.has(tag) && out && !out.endsWith('\\n')) out += '\\n';
        for (const child of el.childNodes) walk(child);
        if (blocks.has(tag) && out && !out.endsWith('\\n')) out += '\\n';
      };
      walk(container);

      let text = out
        .replace(/\\u00a0/g, ' ')
        .replace(/[ \\t]+\\n/g, '\\n')
        .replace(/\\n{3,}/g, '\\n\\n')
        .trim();
      text = text.replace(/^Gemini\\s+said\\s*\\n?/i, '').trim();

      const complete = [...turn.querySelectorAll(args.completeSel)].some(visible);
      const hasContinue =
        [...document.querySelectorAll(args.continueSel)].some(visible) ||
        [...document.querySelectorAll('button')].some(
          (b) => visible(b) && /continue generating/i.test(b.textContent ?? ''),
        );
      return { text, complete, hasContinue, errorBanner: readBanner() };
    })(${JSON.stringify(args)})`)) as PageProbe;
  }

  private classifyError(
    text: string,
    errorBanner: string | null,
    streamedChars: number,
  ): PhantomError | null {
    const candidate = (errorBanner ?? (text.length < 400 ? text.slice(0, 250) : '')).trim();
    if (!candidate) return null;
    // Once a real answer has started streaming, incidental words aren't fatal errors.
    if (streamedChars > 80 && !errorBanner) return null;

    if (RATE_LIMIT_MARKERS.some((re) => re.test(candidate))) {
      return new RateLimitError(candidate);
    }
    if (ERROR_MARKERS.some((re) => re.test(candidate))) {
      return new UpstreamError(`Gemini Web returned an error: ${candidate}`);
    }
    return null;
  }
}

export function diffText(prev: string, next: string): string {
  if (next.startsWith(prev)) return next.slice(prev.length);
  if (prev.startsWith(next)) return '';
  let i = 0;
  while (i < prev.length && i < next.length && prev[i] === next[i]) i += 1;
  return next.slice(i);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
