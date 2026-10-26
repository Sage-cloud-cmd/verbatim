import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobFailure } from "@verbatim/core";
import { checkEphemeralUrl } from "../sources/ephemeral";
import { download } from "./download";
import { checkBaseUrl, checkPublicUrl, isInternalHost } from "./url-safety";

describe("isInternalHost", () => {
  test.each([
    "127.0.0.1",
    "2130706433", // 127.0.0.1 as one integer
    "017700000001", // octal
    "0x7f.1", // hex, short form
    "127.1", // short form
    "0177.0.0.1",
    "0.0.0.0",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254", // cloud metadata
    "100.64.0.1",
    "198.18.0.5",
    "224.0.0.1",
    "255.255.255.255",
    "[::1]",
    "[::]",
    "[fe80::1]",
    "[fd00::1]",
    "[::ffff:7f00:1]", // IPv4-mapped 127.0.0.1
    "::ffff:10.0.0.1",
    "[64:ff9b::a00:1]", // NAT64 of 10.0.0.1
    "[2002:c0a8:101::]", // 6to4 of 192.168.1.1
    "localhost",
    "LOCALHOST.",
    "printer.local",
    "api.localhost",
    "metadata.google.internal",
    "intranet",
  ])("%s is internal", (host) => {
    expect(isInternalHost(host)).toBe(true);
  });

  test.each([
    "8.8.8.8",
    "1.1.1.1",
    "172.32.0.1",
    "192.169.0.1",
    "[2606:4700:4700::1111]",
    "[::ffff:808:808]",
    "example.com",
    "www.bilibili.com",
    "localhost.example.com",
  ])("%s is public", (host) => {
    expect(isInternalHost(host)).toBe(false);
  });
});

describe("checkPublicUrl", () => {
  test.each([
    "http://2130706433/a.mp3",
    "http://0x7f000001/a.mp3",
    "http://127.1/a.mp3",
    "http://[::ffff:127.0.0.1]/a.mp3",
    "http://user:pw@example.com/a.mp3",
    "ftp://example.com/a.mp3",
    "file:///etc/passwd",
    "https://example.com:8443/a.mp3",
  ])("rejects %s", (url) => {
    expect(checkPublicUrl(url).ok).toBe(false);
  });

  test("allows a public URL and drops the fragment", () => {
    const checked = checkPublicUrl("https://example.com/a.mp3?x=1#t=3");
    expect(checked.ok && checked.url.toString()).toBe("https://example.com/a.mp3?x=1");
  });
});

describe("checkBaseUrl", () => {
  test.each([
    ["https://api.example.com/v1/", "https://api.example.com/v1"],
    ["http://1.2.3.4:3000/v1", "http://1.2.3.4:3000/v1"],
  ])("accepts %s", (input, base) => {
    expect(checkBaseUrl(input)).toEqual({ ok: true, base });
  });

  test.each([
    "http://127.0.0.1:11434/v1",
    "http://192.168.1.10/v1",
    "http://localhost:8000/v1",
    "https://api.example.com/v1?key=x",
    "https://api.example.com/v1#x",
    "https://user:pw@api.example.com/v1",
  ])("rejects %s", (input) => {
    expect(checkBaseUrl(input).ok).toBe(false);
  });
});

describe("checkEphemeralUrl", () => {
  test.each([
    ["douyin", "https://v26-web.douyinvod.com/abc/media-audio-und-mp4a/?sig=1"],
    ["xiaoe", "https://encrypt-k-vod.xet.tech/9a/abc.mp3?sign=1&t=2"],
    ["xiaoe", "https://v-vod-k.xiaoeknow.com/9a/b/main.mp3?sign=1&t=2"],
  ] as const)("accepts %s audio", (platform, url) => {
    expect(checkEphemeralUrl(platform, url)).not.toBeNull();
  });

  test.each([
    ["douyin", "http://v26-web.douyinvod.com/abc/audio.mp4"],
    ["douyin", "https://v26-web.douyinvod.com/abc/video.mp4"],
    ["douyin", "https://v1.douyinvod.com.evil.com/audio.mp4"],
    ["douyin", "https://v26-web.douyinvod.com:8443/audio.mp4"],
    ["douyin", `https://v26-web.douyinvod.com/audio?${"x".repeat(12_001)}`],
    ["xiaoe", "https://other.xet.tech/abc.mp3"],
    ["xiaoe", "https://encrypt-k-vod.xet.tech/abc.m3u8"],
    ["xiaoe", "https://v-vod-k.xiaoeknow.com/drm/main.m3u8"],
    ["xiaoe", "https://v-vod-k.xiaoeknow.com.evil.com/main.mp3"],
    ["xiaoe", "http://v-vod-k.xiaoeknow.com/main.mp3"],
    ["bilibili", "https://encrypt-k-vod.xet.tech/abc.mp3"],
  ] as const)("rejects %s %s", (platform, url) => {
    expect(checkEphemeralUrl(platform, url)).toBeNull();
  });
});

describe("download redirects", () => {
  async function attempt(fetch: typeof globalThis.fetch, follow: boolean): Promise<unknown> {
    const dir = await mkdtemp(join(tmpdir(), "vb-dl-"));
    try {
      await download({
        fetch,
        url: new URL("https://media.example.com/a.mp3"),
        headers: {},
        followRedirect: follow
          ? (target) => {
              const hop = checkPublicUrl(target);
              if (!hop.ok) throw new JobFailure("download_failed", hop.reason);
              return hop.url;
            }
          : undefined,
        maxBytes: 1024,
        acceptContentType: () => true,
        onStatus: (status) => new JobFailure("download_failed", `HTTP ${status}`),
        dest: join(dir, "out.mp3"),
        label: "测试",
        totalMs: 5_000,
        signal: new AbortController().signal,
      });
      return "downloaded";
    } catch (error) {
      expect(await readdir(dir)).toEqual([]);
      return error instanceof JobFailure ? error.code : error;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  test("a redirect into the private network is refused", async () => {
    let requests = 0;
    const fake = (async (input: string | URL) => {
      requests++;
      return String(input).startsWith("https://media.example.com")
        ? new Response(null, {
            status: 302,
            headers: { location: "http://169.254.169.254/latest" },
          })
        : new Response("secret");
    }) as unknown as typeof globalThis.fetch;
    expect(await attempt(fake, true)).toBe("download_failed");
    expect(requests).toBe(1);
  });

  test("redirects stop after six hops", async () => {
    let requests = 0;
    const loop = (async () => {
      requests++;
      return new Response(null, { status: 302, headers: { location: `/hop${requests}.mp3` } });
    }) as unknown as typeof globalThis.fetch;
    expect(await attempt(loop, true)).toBe("download_failed");
    expect(requests).toBe(7);
  });

  test("an ephemeral download never follows a redirect", async () => {
    let requests = 0;
    const fake = (async (input: string | URL) => {
      requests++;
      return String(input).startsWith("https://cdn.example.com")
        ? new Response("audio bytes")
        : new Response(null, {
            status: 302,
            headers: { location: "https://cdn.example.com/a.mp3" },
          });
    }) as unknown as typeof globalThis.fetch;
    expect(await attempt(fake, false)).toBe("download_failed");
    expect(requests).toBe(1);
  });

  test("a body over the limit is rejected and leaves nothing behind", async () => {
    const big = (async () =>
      new Response(new Uint8Array(4096))) as unknown as typeof globalThis.fetch;
    expect(await attempt(big, true)).toBe("media_too_large");
  });
});
