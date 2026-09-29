/**
 * Which URLs the server may fetch. Deliberately no DNS lookups: the development machine runs
 * Clash Fake-IP, where every name resolves into 198.18.0.0/15, so judging by resolved addresses
 * would block everything. Instead: names are allowed unless they are local by definition, IP
 * literals must be public (in every spelling a URL parser accepts), and redirects are followed by
 * hand with every hop checked again.
 */

/** Parses IPv4 the way `inet_aton` does: 1–4 parts, each decimal, octal (`0…`) or hex (`0x…`). */
export function parseIpv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length === 0 || parts.length > 4) return null;
  const values: number[] = [];
  for (const part of parts) {
    let value: number;
    if (/^0x[0-9a-f]*$/i.test(part)) value = part.length === 2 ? 0 : Number.parseInt(part, 16);
    else if (/^0[0-7]+$/.test(part)) value = Number.parseInt(part, 8);
    else if (/^(0|[1-9][0-9]*)$/.test(part)) value = Number.parseInt(part, 10);
    else return null;
    values.push(value);
  }
  const last = values.pop() ?? 0;
  if (values.some((v) => v > 255) || last >= 256 ** (4 - values.length)) return null;
  const bytes = [...values];
  for (let i = 4 - values.length - 1; i >= 0; i--) bytes.push(Math.floor(last / 256 ** i) % 256);
  return bytes;
}

function ipv4IsPublic([a = 0, b = 0, c = 0]: number[]): boolean {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false; // this-net, private, loopback, multicast, reserved
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // IETF protocol, TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking (and Fake-IP)
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

function parseIpv6(host: string): number[] | null {
  if (!host.includes(":")) return null;
  let text = host;
  const embedded: number[] = [];
  const dotted = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(2).map(Number) as [number, number, number, number];
    if (Math.max(a, b, c, d) > 255) return null;
    embedded.push(a * 256 + b, c * 256 + d);
    const prefix = dotted[1] ?? "";
    text = prefix.endsWith("::") ? prefix : prefix.slice(0, -1);
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves[1] ? halves[1].split(":") : [];
  const explicit = head.length + rest.length + embedded.length;
  if (halves.length === 1 ? explicit !== 8 : explicit > 7) return null;
  const words: number[] = [];
  for (const piece of [...head, ...Array<string>(8 - explicit).fill("0"), ...rest]) {
    if (!/^[0-9a-f]{1,4}$/i.test(piece)) return null;
    words.push(Number.parseInt(piece, 16));
  }
  return [...words, ...embedded];
}

function ipv6IsPublic(w: number[]): boolean {
  const [w0 = 0, w1 = 0, w2 = 0, w3 = 0, w4 = 0, w5 = 0, w6 = 0, w7 = 0] = w;
  const embedded = [w6 >> 8, w6 & 255, w7 >> 8, w7 & 255];
  // IPv4-mapped, IPv4-compatible and NAT64 addresses reach the embedded IPv4 address.
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && (w5 === 0 || w5 === 0xffff)) {
    return w5 === 0xffff || w6 !== 0 ? ipv4IsPublic(embedded) : false;
  }
  if (w0 === 0x64 && w1 === 0xff9b) return ipv4IsPublic(embedded);
  if (w0 === 0x2002) return ipv4IsPublic([w1 >> 8, w1 & 255, w2 >> 8, w2 & 255]); // 6to4
  if ((w0 & 0xe000) !== 0x2000) return false; // only global unicast 2000::/3
  if (w0 === 0x2001 && w1 < 0x200) return false; // IETF protocol assignments incl. Teredo
  if (w0 === 0x2001 && w1 === 0xdb8) return false; // documentation
  return true;
}

/** True when `hostname` names this machine, a private network or a reserved range. */
export function isInternalHost(hostname: string): boolean {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (host === "") return true;
  const v6 = parseIpv6(host);
  if (v6) return !ipv6IsPublic(v6);
  if (host.includes(":")) return true;
  const v4 = parseIpv4(host);
  if (v4) return !ipv4IsPublic(v4);
  if (!host.includes(".")) return true; // localhost, intranet names, docker service names
  return /(^|\.)(localhost|local|internal)$/.test(host);
}

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

/**
 * A URL the server may fetch from a platform or public host: http(s), no credentials, a public
 * host, and (unless `allowPort`) the scheme's default port. Returns a normalised copy without fragment.
 */
export function checkPublicUrl(value: string | URL, { allowPort = false } = {}): UrlCheck {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { ok: false, reason: "链接格式无效" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: "只支持 http 或 https 链接" };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, reason: "链接不能包含用户名或密码" };
  }
  if (!allowPort && url.port !== "") return { ok: false, reason: "链接不能使用非默认端口" };
  if (isInternalHost(url.hostname)) return { ok: false, reason: "链接指向本机、内网或保留地址" };
  url.hash = "";
  return { ok: true, url };
}

/**
 * A provider base URL a person typed: http(s), public host, any port, no credentials, query or
 * fragment. Returned without the trailing slash so paths can be appended.
 */
export function checkBaseUrl(
  value: string,
): { ok: true; base: string } | { ok: false; reason: string } {
  const trimmed = value.trim();
  if (/[?#]/.test(trimmed)) return { ok: false, reason: "接口地址不能包含查询参数" };
  const checked = checkPublicUrl(trimmed, { allowPort: true });
  if (!checked.ok) return checked;
  return { ok: true, base: checked.url.toString().replace(/\/+$/, "") };
}
