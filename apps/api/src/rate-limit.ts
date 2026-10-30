/** Keys kept before the ones that went quiet are dropped: per-address keys never stop arriving. */
const SWEEP_ABOVE = 10_000;

/** At most `max` events per key in any sliding `windowMs`. In memory: one API process. */
export class RateLimiter {
  readonly #hits = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  take(key: string): boolean {
    const at = this.now();
    if (this.#hits.size > SWEEP_ABOVE) {
      for (const [k, hits] of this.#hits) {
        if (hits.every((t) => at - t >= this.windowMs)) this.#hits.delete(k);
      }
    }
    const recent = (this.#hits.get(key) ?? []).filter((t) => at - t < this.windowMs);
    if (recent.length >= this.max) {
      this.#hits.set(key, recent);
      return false;
    }
    recent.push(at);
    this.#hits.set(key, recent);
    return true;
  }
}

/** The /64 an IPv6 address is in, e.g. `2001:db8:1:2::/64`, however the address was written. */
function ipv6Network(address: string): string {
  const [head = "", tail] = address.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  // `::` stands for as many zero groups as it takes to make eight.
  const gap = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const groups = [...left, ...Array<string>(gap).fill("0"), ...right];
  const network = groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, ""));
  return `${network.join(":")}::/64`;
}

/**
 * Who to count a request without a session against: the address the reverse proxy saw, from
 * `X-Real-IP` (deploy/nginx-proxy.conf overwrites whatever the client sent, and the API listens on
 * loopback only, so it can be believed). An IPv6 address counts as its /64: one line owns that
 * whole network and could otherwise come from a fresh address every time. Without the header
 * (development, tests) all requests share one budget rather than having none.
 */
export function clientAddress(request: Request): string {
  const address = request.headers.get("x-real-ip")?.trim().toLowerCase();
  if (!address) return "unknown";
  if (!address.includes(":")) return address;
  // An IPv4 address written as IPv6 (`::ffff:203.0.113.7`) is still that IPv4 address.
  const mapped = /:(\d+\.\d+\.\d+\.\d+)$/.exec(address)?.[1];
  return mapped ?? ipv6Network(address);
}
