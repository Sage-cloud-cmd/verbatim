export type RateLimitVerdict = { ok: true } | { ok: false; retryAfterSeconds: number };

/**
 * Fixed-window counter per key (one window per person). In memory: the API is a single process,
 * and a restart forgetting the counts only ever lets a few more requests through.
 */
export function createRateLimiter(options: {
  limit: number;
  windowMs: number;
  now?: () => number;
}): (key: string) => RateLimitVerdict {
  const { limit, windowMs, now = Date.now } = options;
  const windows = new Map<string, { start: number; count: number }>();
  return (key) => {
    const time = now();
    if (windows.size > 10_000) {
      for (const [k, w] of windows) if (time - w.start >= windowMs) windows.delete(k);
    }
    let window = windows.get(key);
    if (!window || time - window.start >= windowMs) {
      window = { start: time, count: 0 };
      windows.set(key, window);
    }
    if (window.count >= limit) {
      return {
        ok: false,
        retryAfterSeconds: Math.max(1, Math.ceil((window.start + windowMs - time) / 1000)),
      };
    }
    window.count++;
    return { ok: true };
  };
}
