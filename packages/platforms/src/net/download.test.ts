import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobFailure } from "@verbatim/core";
import { type DownloadOptions, download } from "./download";

let dir = "";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "vb-download-"));
});
afterEach(async () => {
  jest.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

/**
 * Media responses that send `sizes[n]` bytes on the n-th request and then nothing more.
 * `state.hungUp` counts the connections the download gave up on (or that were aborted).
 */
function stalling(sizes: number[]) {
  const state = { hungUp: 0, requests: 0 };
  const fetch = (async (_url: string | URL, init?: RequestInit) => {
    const first = new Uint8Array(sizes[state.requests++] ?? 1);
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        init?.signal?.addEventListener("abort", () => {
          state.hungUp++;
          controller.error(new DOMException("aborted", "AbortError"));
        });
      },
      pull(controller) {
        if (sent) return new Promise<void>(() => {});
        sent = true;
        controller.enqueue(first);
        return undefined;
      },
    });
    return new Response(body, { headers: { "content-type": "audio/mp4" } });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, state };
}

const options = (
  fetch: typeof globalThis.fetch,
  extra: Partial<DownloadOptions> = {},
): DownloadOptions => ({
  fetch,
  url: new URL("https://cdn.example.com/media.m4a"),
  headers: {},
  maxBytes: 1024 * 1024,
  acceptContentType: () => true,
  onStatus: (status: number) => new JobFailure("download_failed", `HTTP ${status}`),
  dest: join(dir, "media.m4a"),
  label: "媒体文件",
  totalMs: 60 * 60_000,
  signal: new AbortController().signal,
  ...extra,
});

test("a download that goes quiet is given up after 20 seconds, no sooner and no later, and tried once more", async () => {
  jest.useFakeTimers();
  const dest = join(dir, "media.m4a");
  const controller = new AbortController();
  const { fetch, state } = stalling([4_096, 8_192]);
  const run = download(options(fetch, { dest, signal: controller.signal })).then(
    () => "finished",
    (error: unknown) => error,
  );
  try {
    // Real file I/O goes on under the fake clock: once the first bytes are on disk, the download
    // is waiting for more.
    const written = () =>
      stat(`${dest}.part`).then(
        (file) => file.size,
        () => 0,
      );
    while ((await written()) < 4_096) await Promise.resolve();
    jest.advanceTimersByTime(19_000);
    expect(state.hungUp).toBe(0);
    jest.advanceTimersByTime(1_500);
    expect(state.hungUp).toBe(1);
    // The second connection (the server ignores the range and starts over) goes quiet the same
    // way, and then the download fails.
    while ((await written()) !== 8_192) await Promise.resolve();
    jest.advanceTimersByTime(19_000);
    expect(state.hungUp).toBe(1);
    jest.advanceTimersByTime(1_500);
    expect(await run).toMatchObject({ code: "download_failed", detail: "媒体文件下载超时" });
    expect(state.requests).toBe(2);
  } finally {
    controller.abort();
    await run;
  }
});

/** A file of `size` bytes that differ from their neighbours, so a stitch in the wrong place shows. */
function media(size: number) {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 7 + (i >> 8)) % 251;
  return bytes;
}

type Asked = { url: string; headers: Headers };
type Step = { cut?: number; range?: boolean; contentRange?: string } | number;

/**
 * A CDN for `file`, answering each request as the script says: a number is that status; `cut`
 * sends that many bytes of the body and then drops the connection; a `Range` request is answered
 * with the rest (206, with `contentRange` if given) or, with `range: false`, with the whole file.
 */
function cdn(file: Uint8Array, script: Step[]) {
  const asked: Asked[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    asked.push({ url: String(input), headers });
    const step = script[asked.length - 1] ?? {};
    if (typeof step === "number") return new Response("no", { status: step });
    const range = /^bytes=(\d+)-$/.exec(headers.get("range") ?? "");
    const from = range && step.range !== false ? Number(range[1]) : 0;
    const body = file.slice(from);
    const { cut } = step;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        if (cut === undefined) {
          // In pieces, as a network delivers it.
          for (let at = 0; at < body.byteLength; at += 10_000) {
            controller.enqueue(body.slice(at, at + 10_000));
          }
          controller.close();
          return;
        }
        controller.enqueue(body.slice(0, cut));
        // The connection drops in the middle of the body.
        setTimeout(() => controller.error(new TypeError("socket closed")), 5);
      },
    });
    return new Response(stream, {
      status: from > 0 ? 206 : 200,
      headers: {
        "content-type": "audio/mp4",
        "content-length": String(body.byteLength),
        etag: '"v1"',
        ...(from > 0
          ? {
              "content-range":
                step.contentRange ?? `bytes ${from}-${file.byteLength - 1}/${file.byteLength}`,
            }
          : {}),
      },
    });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, asked };
}

const saved = async () => new Uint8Array(await readFile(join(dir, "media.m4a")));
const leftOver = (dest = join(dir, "media.m4a")) =>
  Promise.all(
    [dest, `${dest}.part`].map((path) =>
      stat(path).then(
        () => path,
        () => null,
      ),
    ),
  );

test("a connection that drops is picked up from the byte it got to, for the same file, and the file comes out whole", async () => {
  const file = media(100_000);
  const { fetch, asked } = cdn(file, [{ cut: 40_000 }, {}]);
  const result = await download(options(fetch));
  expect(result.bytes).toBe(100_000);
  expect(await saved()).toEqual(file);
  expect(asked).toHaveLength(2);
  expect(asked[0]?.headers.get("range")).toBeNull();
  expect(asked[1]?.headers.get("range")).toBe("bytes=40000-");
  expect(asked[1]?.headers.get("if-range")).toBe('"v1"');
});

test("a server that sends the whole file again is written from the start, not after what was there, and the progress does not drop", async () => {
  const file = media(100_000);
  const { fetch, asked } = cdn(file, [{ cut: 40_000 }, { range: false }]);
  const reported: number[] = [];
  await download(options(fetch, { onProgress: (fraction) => reported.push(fraction) }));
  expect(asked).toHaveLength(2);
  expect(await saved()).toEqual(file);
  expect(reported.at(-1)).toBe(1);
  expect(reported.every((fraction, i) => i === 0 || fraction > (reported[i - 1] ?? 0))).toBe(true);
});

test("the second attempt is the last: when it drops too, the download fails and leaves nothing", async () => {
  const { fetch, asked } = cdn(media(100_000), [{ cut: 40_000 }, { cut: 10_000 }, {}]);
  await expect(download(options(fetch))).rejects.toMatchObject({
    code: "download_failed",
    detail: "媒体文件下载失败",
  });
  expect(asked).toHaveLength(2);
  expect(await leftOver()).toEqual([null, null]);
});

test.each([
  ["the first answer", [404, {}]],
  ["the answer to picking up", [{ cut: 40_000 }, 404, {}]],
] as [string, Step[]][])(
  "a refusal is final, %s included: nothing more is asked",
  async (_, script) => {
    const { fetch, asked } = cdn(media(100_000), script);
    await expect(download(options(fetch))).rejects.toMatchObject({
      code: "download_failed",
      detail: "HTTP 404",
    });
    expect(asked).toHaveLength(script.length - 1);
    expect(await leftOver()).toEqual([null, null]);
  },
);

test.each(["bytes 0-99999/100000", "bytes 40000-99999/200000", "bytes */100000"])(
  "an answer to picking up that is not the rest of the same file (%s) is refused, never stitched on",
  async (contentRange) => {
    const { fetch } = cdn(media(100_000), [{ cut: 40_000 }, { contentRange }]);
    await expect(download(options(fetch))).rejects.toMatchObject({
      code: "download_failed",
      detail: "媒体文件续传的内容对不上",
    });
    expect(await leftOver()).toEqual([null, null]);
  },
);

test("the second attempt starts from the address the caller gave and goes through every redirect check again", async () => {
  const file = media(50_000);
  const { fetch: served } = cdn(file, [{ cut: 20_000 }, {}]);
  const hops: string[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    hops.push(url);
    if (url === "https://example.com/watch.m4a") {
      return new Response(null, {
        status: 302,
        headers: { location: "https://cdn.example.com/signed.m4a?sig=1" },
      });
    }
    return served(input, init);
  }) as unknown as typeof globalThis.fetch;
  const checked: string[] = [];
  await download(
    options(fetch, {
      url: new URL("https://example.com/watch.m4a"),
      followRedirect: (target) => {
        checked.push(target.toString());
        return target;
      },
    }),
  );
  expect(hops).toEqual([
    "https://example.com/watch.m4a",
    "https://cdn.example.com/signed.m4a?sig=1",
    "https://example.com/watch.m4a",
    "https://cdn.example.com/signed.m4a?sig=1",
  ]);
  expect(checked).toEqual([
    "https://cdn.example.com/signed.m4a?sig=1",
    "https://cdn.example.com/signed.m4a?sig=1",
  ]);
  expect(await saved()).toEqual(file);
});
