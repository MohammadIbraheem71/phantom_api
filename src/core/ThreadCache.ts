import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { NormalizedMessage } from '../types/openai.js';

interface CacheEntry {
  url: string;
  answer?: string;
  usedAt: number;
}

export class ThreadCache {
  private entries: Map<string, CacheEntry> = new Map();

  constructor(
    private readonly file: string,
    private readonly maxEntries: number,
  ) {
    this.load();
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, CacheEntry | string>;
      for (const [key, value] of Object.entries(raw)) {
        if (typeof value === 'string') {
          this.entries.set(key, { url: value, usedAt: 0 });
        } else if (value && typeof value.url === 'string') {
          this.entries.set(key, {
            url: value.url,
            ...(typeof value.answer === 'string' ? { answer: value.answer } : {}),
            usedAt: value.usedAt ?? 0,
          });
        }
      }
    } catch {
      // Corrupt cache: start empty rather than failing requests.
    }
  }

  private save(): void {
    const obj: Record<string, CacheEntry> = {};
    for (const [key, value] of this.entries) obj[key] = value;
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  findBest(
    messages: NormalizedMessage[],
  ): { url: string; matchedThroughIndex: number; answer?: string } | null {
    const prefixes = prefixCandidates(messages);
    for (let i = prefixes.length - 1; i >= 0; i -= 1) {
      const { hash, index } = prefixes[i];
      const entry = this.entries.get(hash);
      if (entry && /^https:\/\/gemini\.google\.com\/app\/[^/?#]+/.test(entry.url)) {
        entry.usedAt = Date.now();
        return {
          url: entry.url,
          matchedThroughIndex: index,
          ...(entry.answer !== undefined ? { answer: entry.answer } : {}),
        };
      }
    }
    return null;
  }

  remember(messages: NormalizedMessage[], url: string, answer?: string): void {
    const prefixes = prefixCandidates(messages);
    const last = prefixes[prefixes.length - 1];
    if (!last) return;
    this.entries.set(last.hash, {
      url,
      ...(answer !== undefined ? { answer } : {}),
      usedAt: Date.now(),
    });

    if (this.entries.size > this.maxEntries) {
      const sorted = [...this.entries.entries()].sort((a, b) => a[1].usedAt - b[1].usedAt);
      for (const [key] of sorted.slice(0, this.entries.size - this.maxEntries)) {
        this.entries.delete(key);
      }
    }
    this.save();
  }
}

export function prefixCandidates(messages: NormalizedMessage[]): Array<{ hash: string; index: number }> {
  const result: Array<{ hash: string; index: number }> = [];
  for (let i = 0; i < messages.length; i += 1) {
    if (messages[i].role === 'user') {
      const hash = createHash('sha256')
        .update(JSON.stringify(messages.slice(0, i + 1)))
        .digest('hex');
      result.push({ hash, index: i });
    }
  }
  return result;
}
