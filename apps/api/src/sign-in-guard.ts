/** `left`: attempts the account still has after this one before sign-in pauses. */
export type SignInVerdict = { ok: true; left: number } | { ok: false; retryAfterSeconds: number };

/** Sign-in attempts an account gets before it pauses: a quick burst, then a slow persistent one. */
const RULES = [
  { max: 5, windowMs: 15 * 60_000 },
  { max: 30, windowMs: 24 * 3_600_000 },
];
const LONGEST_WINDOW_MS = Math.max(...RULES.map((rule) => rule.windowMs));

/**
 * Caps password guesses per account, wherever they come from: Better Auth's own limit is per
 * address, which a guesser gets around by changing address.
 *
 * An attempt counts from the moment it starts, so a burst of parallel guesses cannot all slip in
 * before the first one fails; signing in clears the count. While an account is paused its
 * password is not checked at all, so the right one is refused too. Sessions that already exist
 * are untouched. Every email is treated alike, whether or not it has an account.
 *
 * In memory: the API is a single process, and a restart only hands a guesser one fresh round.
 */
export function createSignInGuard(options: { now?: () => number; maxTracked?: number } = {}) {
  const { now = Date.now, maxTracked = 20_000 } = options;
  const attempts = new Map<string, number[]>();

  return {
    /** Call before the password is checked, with the email exactly as it will be looked up. */
    begin(key: string): SignInVerdict {
      const at = now();
      const times = (attempts.get(key) ?? []).filter((t) => at - t < LONGEST_WINDOW_MS);
      let retryAt = 0;
      let left = Number.POSITIVE_INFINITY;
      for (const rule of RULES) {
        const inWindow = times.filter((t) => at - t < rule.windowMs);
        // Open again once enough of the oldest attempts have aged out of the window.
        const blocking = inWindow[inWindow.length - rule.max];
        if (blocking !== undefined) retryAt = Math.max(retryAt, blocking + rule.windowMs);
        left = Math.min(left, rule.max - inWindow.length - 1);
      }
      if (retryAt > at) {
        return { ok: false, retryAfterSeconds: Math.ceil((retryAt - at) / 1000) };
      }
      if (!attempts.has(key) && attempts.size >= maxTracked) {
        for (const [k, ts] of attempts) {
          if (ts.every((t) => at - t >= LONGEST_WINDOW_MS)) attempts.delete(k);
        }
        // Emails are whatever a caller sends. Forgetting old ones to make room would let a
        // flood of made-up emails lift a real account's pause, so new ones wait instead.
        if (attempts.size >= maxTracked) return { ok: false, retryAfterSeconds: 60 };
      }
      times.push(at);
      attempts.set(key, times);
      return { ok: true, left };
    },

    /** The account signed in, or an admin gave it a new password. */
    clear(key: string): void {
      attempts.delete(key);
    },
  };
}

export type SignInGuard = ReturnType<typeof createSignInGuard>;
