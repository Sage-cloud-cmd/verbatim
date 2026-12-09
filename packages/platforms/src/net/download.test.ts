import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobFailure } from "@verbatim/core";
import { type DownloadOptions, download, PIECE_BYTES } from "./download";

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

/**
 * A server holding `file` that answers byte ranges as a CDN does (206, `Content-Range`), or the
 * whole file when asked without one. `script(n, range)` may answer the n-th request (from 0) its
 * own way; `state` counts the requests and the most at once.
 */
function rangeServer(
  file: Uint8Array,
  script: (
    n: number,
    range: [number, number] | null,
    signal: AbortSignal | undefined,
  ) => Response | null = () => null,
) {
  const state = { requests: 0, inFlight: 0, most: 0, ranges: 0 };
  const fetch = (async (_url: string | URL, init?: RequestInit) => {
    const n = state.requests++;
    state.inFlight++;
    state.most = Math.max(state.most, state.inFlight);
    try {
      await Bun.sleep(1);
      const header = new Headers(init?.headers).get("range");
      const match = header ? /^bytes=(\d+)-(\d+)$/.exec(header) : null;
      const range: [number, number] | null = match ? [Number(match[1]), Number(match[2])] : null;
      const scripted = script(n, range, init?.signal ?? undefined);
      if (scripted) return scripted;
      const common = { "content-type": "video/mp4", "accept-ranges": "bytes", etag: '"v1"' };
      if (!range) {
        return new Response(file, {
          headers: { ...common, "content-length": String(file.byteLength) },
        });
      }
      state.ranges++;
      const [from, last] = range;
      return new Response(file.slice(from, last + 1), {
        status: 206,
        headers: {
          ...common,
          "content-length": String(last + 1 - from),
          "content-range": `bytes ${from}-${last}/${file.byteLength}`,
        },
      });
    } finally {
      state.inFlight--;
    }
  }) as unknown as typeof globalThis.fetch;
  return { fetch, state };
}

/** 40 MB that differ byte to byte, so a piece in the wrong place shows. */
function bigFile(): Uint8Array {
  const file = new Uint8Array(40 * 1024 * 1024);
  for (let i = 0; i < file.length; i += 4096) file[i] = (i / 4096) % 251;
  file[file.length - 1] = 7;
  return file;
}

test("a large file whose server takes ranges comes in pieces side by side, byte for byte", async () => {
  const file = bigFile();
  const { fetch, state } = rangeServer(file);
  const dest = join(dir, "lesson.mp4");
  const result = await download(options(fetch, { dest, maxBytes: 100 * 1024 * 1024 }));
  expect(result.bytes).toBe(file.byteLength);
  expect(Buffer.compare(await readFile(dest), Buffer.from(file))).toBe(0);
  // Every piece once, many at once, after the first answer told the size.
  expect(state.ranges).toBe(Math.ceil(file.byteLength / PIECE_BYTES));
  expect(state.most).toBeGreaterThanOrEqual(5);
  await expect(stat(`${dest}.part`)).rejects.toThrow();
});

test("a piece whose connection breaks off is asked again for the bytes it still lacks", async () => {
  const file = bigFile();
  let broke = false;
  const asked: string[] = [];
  const { fetch } = rangeServer(file, (_n, range) => {
    if (range) asked.push(`${range[0]}-${range[1]}`);
    // The second piece sends 1 MB, then its connection drops.
    if (!broke && range?.[0] === PIECE_BYTES) {
      broke = true;
      let sent = false;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent) {
            controller.error(new TypeError("connection reset"));
            return;
          }
          sent = true;
          controller.enqueue(file.slice(range[0], range[0] + 1024 * 1024));
        },
      });
      return new Response(body, {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-range": `bytes ${range[0]}-${range[1]}/${file.byteLength}`,
        },
      });
    }
    return null;
  });
  const dest = join(dir, "lesson.mp4");
  await download(options(fetch, { dest, maxBytes: 100 * 1024 * 1024 }));
  expect(Buffer.compare(await readFile(dest), Buffer.from(file))).toBe(0);
  expect(asked).toContain(`${PIECE_BYTES + 1024 * 1024}-${2 * PIECE_BYTES - 1}`);
});

test("a range answered with the wrong bytes fails the download and leaves nothing behind", async () => {
  const file = bigFile();
  const { fetch } = rangeServer(file, (_n, range) =>
    range?.[0] === 2 * PIECE_BYTES
      ? new Response(file.slice(0, 10), {
          status: 206,
          headers: { "content-range": `bytes 0-9/${file.byteLength}` },
        })
      : null,
  );
  const dest = join(dir, "lesson.mp4");
  await expect(
    download(options(fetch, { dest, maxBytes: 100 * 1024 * 1024 })),
  ).rejects.toMatchObject({
    code: "download_failed",
  });
  await expect(stat(dest)).rejects.toThrow();
  await expect(stat(`${dest}.part`)).rejects.toThrow();
});

test("without range support, or below the size for it, the file comes in one stream", async () => {
  const file = bigFile();
  const plain = rangeServer(file, (_n, range) =>
    range ? null : new Response(file, { headers: { "content-length": String(file.byteLength) } }),
  );
  await download(options(plain.fetch, { dest: join(dir, "a.mp4"), maxBytes: 100 * 1024 * 1024 }));
  expect(plain.state.requests).toBe(1);
  const small = rangeServer(file.slice(0, 1024 * 1024));
  await download(options(small.fetch, { dest: join(dir, "b.mp4"), maxBytes: 100 * 1024 * 1024 }));
  expect(small.state.requests).toBe(1);
});

test("a piece the server keeps answering short is given up after a few tries, not asked for good", async () => {
  const file = bigFile();
  let short = 0;
  const { fetch } = rangeServer(file, (_n, range) => {
    if (range?.[0] !== 0) return null;
    short++;
    return new Response(new Uint8Array(0), {
      status: 206,
      headers: { "content-range": `bytes ${range[0]}-${range[1]}/${file.byteLength}` },
    });
  });
  const dest = join(dir, "lesson.mp4");
  await expect(
    download(options(fetch, { dest, maxBytes: 100 * 1024 * 1024 })),
  ).rejects.toMatchObject({
    code: "download_failed",
  });
  expect(short).toBe(4);
  await expect(stat(`${dest}.part`)).rejects.toThrow();
});

test("a connection that crawls is dropped and the rest of its piece asked for on a new one", async () => {
  const file = bigFile();
  let crawled = false;
  const asked: string[] = [];
  const { fetch } = rangeServer(file, (_n, range, signal) => {
    if (range) asked.push(`${range[0]}-${range[1]}`);
    // The second piece's first connection sends 64 KB, then next to nothing.
    if (!crawled && range?.[0] === PIECE_BYTES) {
      crawled = true;
      let sent = false;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          // As a real connection does, it ends when it is dropped.
          signal?.addEventListener("abort", () =>
            controller.error(new DOMException("aborted", "AbortError")),
          );
        },
        async pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(file.slice(range[0], range[0] + 64 * 1024));
            return;
          }
          await Bun.sleep(1_000);
        },
      });
      return new Response(body, {
        status: 206,
        headers: { "content-range": `bytes ${range[0]}-${range[1]}/${file.byteLength}` },
      });
    }
    return null;
  });
  const dest = join(dir, "lesson.mp4");
  await download(options(fetch, { dest, maxBytes: 100 * 1024 * 1024, slowWindowMs: 60 }));
  expect(Buffer.compare(await readFile(dest), Buffer.from(file))).toBe(0);
  expect(asked).toContain(`${PIECE_BYTES + 64 * 1024}-${2 * PIECE_BYTES - 1}`);
});
