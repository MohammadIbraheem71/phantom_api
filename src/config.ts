import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid integer for ${name}: ${raw}`);
  }
  return value;
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  throw new Error(`Invalid boolean for ${name}: ${raw}`);
}

export interface Config {
  host: string;
  port: number;
  apiKey: string;
  headless: boolean;
  dataDir: string;
  profileDir: string;
  threadsFile: string;
  turnTimeoutMs: number;
  maxCachedThreads: number;
}

/** Avoids Google treating chrome-headless-shell as an anonymous/bot browser. */
export const REALISTIC_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.4 Safari/537.36';

let cached: Config | null = null;

export function loadConfig(): Config {
  if (cached) return cached;

  const dataDir = resolve(process.env.DATA_DIR ?? './data');
  mkdirSync(dataDir, { recursive: true });

  const keyFile = resolve(dataDir, 'api-key');
  let apiKey = process.env.PHANTOM_API_KEY?.trim() ?? '';
  if (!apiKey) {
    if (existsSync(keyFile)) {
      apiKey = readFileSync(keyFile, 'utf8').trim();
    }
    if (!apiKey) {
      apiKey = randomBytes(24).toString('hex');
      writeFileSync(keyFile, apiKey + '\n', { mode: 0o600 });
    }
  }

  cached = {
    host: process.env.HOST ?? '127.0.0.1',
    port: envInt('PORT', 3000),
    apiKey,
    headless: envBool('HEADLESS', !process.env.DISPLAY),
    dataDir,
    profileDir: resolve(dataDir, 'profile'),
    threadsFile: resolve(dataDir, 'threads.json'),
    turnTimeoutMs: envInt('TURN_TIMEOUT_MS', 180_000),
    maxCachedThreads: envInt('MAX_CACHED_THREADS', 200),
  };
  return cached;
}

export function cachedChromiumPath(headless: boolean): string | undefined {
  const dir = resolve(homedir(), '.cache', 'ms-playwright');
  if (!existsSync(dir)) return undefined;

  const full = resolve(dir, 'chromium-1248', 'chrome-linux64', 'chrome');
  // Prefer the much lighter headless shell for headless API serving; headful needs full Chrome.
  if (headless) {
    const shell = resolve(
      dir,
      'chromium_headless_shell-1248',
      'chrome-headless-shell-linux64',
      'chrome-headless-shell',
    );
    if (existsSync(shell)) return shell;
  }
  if (existsSync(full)) return full;

  return undefined;
}
