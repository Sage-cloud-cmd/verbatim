import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobFailure } from "@verbatim/core";
import { download } from "./download";

let dir = "";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "vb-download-"));
});
afterEach(async () => {
  jest.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

/**
 * A media response that sends `first` and then nothing more. `state.hungUp` turns true the
 * moment the download gives up on the connection (or is aborted).
 */
function stalling(first: Uint8Array) {
  const state = { hungUp: false };
  const fetch = (async (_url: string | URL, init?: RequestInit) => {
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        init?.signal?.addEventListener("abort", () => {
          state.hungUp = true;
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

test("a download that goes quiet is given up after 20 seconds, no sooner and no later", async () => {
  jest.useFakeTimers();
  const dest = join(dir, "media.m4a");
  const controller = new AbortController();
  const { fetch, state } = stalling(new Uint8Array(4_096));
  const run = download({
    fetch,
    url: new URL("https://cdn.example.com/media.m4a"),
    headers: {},
    maxBytes: 1024 * 1024,
    acceptContentType: () => true,
    onStatus: (status) => new JobFailure("download_failed", `HTTP ${status}`),
    dest,
    label: "媒体文件",
    totalMs: 60 * 60_000,
    signal: controller.signal,
  }).then(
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
    expect(state.hungUp).toBe(false);
    jest.advanceTimersByTime(1_500);
    expect(state.hungUp).toBe(true);
    expect(await run).toMatchObject({ code: "download_failed", detail: "媒体文件下载超时" });
  } finally {
    controller.abort();
    await run;
  }
});
