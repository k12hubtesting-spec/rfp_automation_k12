interface CachedEntry<T> {
  data: T;
  cachedAt: number;
}

const MAX_CACHE_ENTRIES = 60;
const clientCache = new Map<string, CachedEntry<unknown>>();

export function getCachedList<T>(key: string, maxAgeMs = 120_000): { data: T; ageMs: number } | null {
  const entry = clientCache.get(key);
  if (!entry) return null;
  const ageMs = Date.now() - entry.cachedAt;
  if (ageMs > maxAgeMs) {
    clientCache.delete(key);
    return null;
  }
  // Touch for LRU order
  clientCache.delete(key);
  clientCache.set(key, entry);
  return { data: entry.data as T, ageMs };
}

export function setCachedList<T>(key: string, data: T): void {
  if (clientCache.has(key)) {
    clientCache.delete(key);
  }
  clientCache.set(key, { data, cachedAt: Date.now() });
  while (clientCache.size > MAX_CACHE_ENTRIES) {
    const oldest = clientCache.keys().next().value;
    if (oldest === undefined) break;
    clientCache.delete(oldest);
  }
}

export function invalidateCachedList(prefix?: string): void {
  if (!prefix) {
    clientCache.clear();
    return;
  }
  for (const key of clientCache.keys()) {
    if (key.startsWith(prefix)) {
      clientCache.delete(key);
    }
  }
}

export function clearAllCachedLists(): void {
  clientCache.clear();
}
