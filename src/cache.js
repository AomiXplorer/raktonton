const store = new Map();

export function getCached(key) {
  const entry = store.get(key);
  if (!entry) return undefined;
  if (entry.expires < Date.now()) {
    store.delete(key);
    return undefined;
  }
  return entry.value;
}

export async function remember(key, ttlMs, producer) {
  const hit = getCached(key);
  if (hit !== undefined) return hit;
  const pending = store.get(`${key}::pending`);
  if (pending) return pending;
  const promise = (async () => {
    try {
      const value = await producer();
      store.set(key, { value, expires: Date.now() + ttlMs });
      return value;
    } finally {
      store.delete(`${key}::pending`);
    }
  })();
  store.set(`${key}::pending`, promise);
  return promise;
}

export function cacheSize() {
  return store.size;
}
