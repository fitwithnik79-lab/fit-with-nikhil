// Lightweight in-memory cache and dirty-checking utilities to minimize redundant Firestore reads & writes

interface CacheEntry<T> {
  data: T;
  timestamp: number;
}

const DEFAULT_TTL_MS = 5 * 60 * 1000; // 5 minutes
const memoryCache = new Map<string, CacheEntry<any>>();
const inflightRequests = new Map<string, Promise<any>>();

export function getCachedData<T>(key: string, ttlMs: number = DEFAULT_TTL_MS): T | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.timestamp > ttlMs) {
    memoryCache.delete(key);
    return null;
  }
  return entry.data as T;
}

export function setCachedData<T>(key: string, data: T): void {
  memoryCache.set(key, { data, timestamp: Date.now() });
}

export function invalidateCache(prefixOrKey: string): void {
  if (memoryCache.has(prefixOrKey)) {
    memoryCache.delete(prefixOrKey);
  }
  for (const key of memoryCache.keys()) {
    if (key.startsWith(prefixOrKey)) {
      memoryCache.delete(key);
    }
  }
}

export function clearAllCaches(): void {
  memoryCache.clear();
  inflightRequests.clear();
}

/**
 * Deduplicates concurrent identical one-time Firestore reads and optionally caches the result.
 */
export async function fetchWithCache<T>(
  key: string,
  fetcher: () => Promise<T>,
  options: { ttlMs?: number; forceRefresh?: boolean } = {}
): Promise<T> {
  const { ttlMs = DEFAULT_TTL_MS, forceRefresh = false } = options;

  if (!forceRefresh) {
    const cached = getCachedData<T>(key, ttlMs);
    if (cached !== null) {
      return cached;
    }
  }

  const existingInflight = inflightRequests.get(key);
  if (existingInflight && !forceRefresh) {
    return existingInflight as Promise<T>;
  }

  const promise = fetcher()
    .then((result) => {
      setCachedData(key, result);
      inflightRequests.delete(key);
      return result;
    })
    .catch((err) => {
      inflightRequests.delete(key);
      throw err;
    });

  inflightRequests.set(key, promise);
  return promise;
}

/**
 * Deep equality check (for JSON-serializable Firestore payloads) to skip no-op writes.
 */
export function isDeepEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a === b;
  if (typeof a !== typeof b) return false;
  if (typeof a !== 'object') return false;

  if (Array.isArray(a) !== Array.isArray(b)) return false;

  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!isDeepEqual(a[i], b[i])) return false;
    }
    return true;
  }

  const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
  const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
  if (keysA.length !== keysB.length) return false;

  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!isDeepEqual(a[key], b[key])) return false;
  }
  return true;
}

/**
 * Strips undefined keys recursively so Firestore addDoc/setDoc/updateDoc never fail on undefined values.
 */
export function sanitizeFirestorePayload<T>(obj: T): T {
  if (Array.isArray(obj)) {
    return obj.map((item) => sanitizeFirestorePayload(item)) as unknown as T;
  }
  if (obj !== null && typeof obj === 'object' && !(obj instanceof Date)) {
    // Preserve Firestore FieldValue / Timestamp objects without breaking them
    const proto = Object.getPrototypeOf(obj);
    if (proto !== Object.prototype && proto !== null) {
      return obj;
    }
    const result: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v !== undefined) {
        result[k] = sanitizeFirestorePayload(v);
      }
    }
    return result as T;
  }
  return obj;
}
