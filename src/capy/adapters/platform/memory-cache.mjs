export const DEFAULT_MAX_ENTRIES = 128;

export class MemoryCache {
  entries = new Map;
  now;
  maxEntries;
  constructor(now = Date.now, maxEntries = DEFAULT_MAX_ENTRIES) {
    this.now = now;
    this.maxEntries = Number.isFinite(maxEntries) && maxEntries > 0 ? Math.floor(maxEntries) : DEFAULT_MAX_ENTRIES;
  }
  get(key) {
    const hit = this.entries.get(key);
    if (!hit)
      return;
    if (hit.expiresAt <= this.now()) {
      this.entries.delete(key);
      return;
    }
    return hit.value;
  }
  set(key, value, ttlMs) {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0)
      return;
    const now = this.now();
    this.sweep(now);
    this.entries.delete(key);
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined)
        break;
      this.entries.delete(oldest);
    }
    this.entries.set(key, { value, expiresAt: now + ttlMs });
  }
  delete(key) {
    this.entries.delete(key);
  }
  clear() {
    this.entries.clear();
  }
  sweep(now) {
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now)
        this.entries.delete(key);
    }
  }
}
