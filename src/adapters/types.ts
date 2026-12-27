import type { Page } from 'playwright-core';
import type { ModelInfo } from '../types/openai.js';

export type SessionState = 'ok' | 'login' | 'blocked';

export interface TurnOptions {
  text: string;
  onDelta?: (delta: string) => void;
  signal?: AbortSignal;
  timeoutMs: number;
}

export interface SiteAdapter {
  readonly id: string;
  readonly models: readonly ModelInfo[];
  checkSession(page: Page): Promise<SessionState>;
  openThread(page: Page, url?: string): Promise<void>;
  sendTurn(page: Page, opts: TurnOptions): Promise<string>;
  stop(page: Page): Promise<void>;
  threadUrl(page: Page): string | undefined;
}
