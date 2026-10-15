import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RecognizedSource } from "@verbatim/core";
import { JobFailure } from "@verbatim/core";
import { createPlatforms } from "../index";

// 学丞 is never contacted: every request is answered from a script, and the media is made with
// ffmpeg in a temporary directory.

const STEM = "0123456789abcdef0123456789abcdef";
const ADDRESS = `https://img.ixuecheng.cn/upload/videos/2026/09/${STEM}.mp4`;
const source: RecognizedSource = {
  platform: "xuecheng",
  canonicalUrl: ADDRESS,
  sourceKey: `xuecheng:${STEM}`,
};

type Sent = { url: string; headers: Record<string, string>; redirect?: string };

function scripted(routes: Record<string, () => Response>) {
  const requests: Sent[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    requests.push({
      url,
      headers: Object.fromEntries(new Headers(init?.headers)),
      redirect: init?.redirect,
    });
    return routes[url]?.() ?? new Response("missing", { status: 404 });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, requests };
}

const which = (name: string) =>
  Bun.which(name) ?? Bun.which(name, { PATH: "/opt/homebrew/bin:/usr/local/bin" });
const ffmpeg = which("ffmpeg");
const ffprobe = which("ffprobe");
const signal = new AbortController().signal;

async function failure(promise: Promise<unknown>): Promise<JobFailure> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof JobFailure) return error;
    throw error;
  }
  throw new Error("expected a failure");
}

describe.skipIf(!ffmpeg || !ffprobe)("fetchMedia for a 学丞 lesson", () => {
  let dir = "";
  let clip = new Uint8Array();

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "vb-xuecheng-"));
    const made = Bun.spawnSync([
      ffmpeg ?? "ffmpeg",
      ...["-v", "error", "-y"],
      ...["-f", "lavfi", "-i", "testsrc=s=160x120:r=10:d=2"],
      ...["-f", "lavfi", "-i", "sine=f=440:d=2", "-shortest"],
      ...["-c:v", "mpeg4", "-pix_fmt", "yuv420p", "-c:a", "aac", join(dir, "clip.mp4")],
    ]);
    expect(made.exitCode).toBe(0);
    clip = await Bun.file(join(dir, "clip.mp4")).bytes();
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const platformsOver = (fetch: typeof globalThis.fetch, maxDownloadBytes?: number) =>
    createPlatforms({
      fetch,
      ffmpegPath: ffmpeg ?? "ffmpeg",
      ffprobePath: ffprobe ?? "ffprobe",
      maxDownloadBytes,
    });
  const workDir = async (name: string) => {
    const work = join(dir, name);
    await Bun.write(join(work, ".keep"), "");
    return work;
  };
  const kept = async (work: string) =>
    (await readdir(work)).filter((name) => name !== ".keep").sort();
  const fetchLesson = (platforms: ReturnType<typeof platformsOver>, work: string, s = source) =>
    platforms.fetchMedia({ kind: "source", source: s }, work, signal, () => {});

  test("downloads the lesson whatever the CDN calls it, anonymously, and has no title of its own", async () => {
    const script = scripted({
      [ADDRESS]: () =>
        new Response(clip, {
          headers: {
            // Observed on the real CDN: some lesson files carry this label.
            "content-type": "application/x-www-form-urlencoded",
            "content-length": String(clip.byteLength),
          },
        }),
    });
    const work = await workDir("ok");
    const media = await fetchLesson(platformsOver(script.fetch), work);
    expect(media.title).toBeNull();
    expect(Math.round(media.durationMs / 1000)).toBe(2);
    expect(await kept(work)).toEqual(["audio.mp3", "cover.jpg"]);
    expect(script.requests.map((r) => r.url)).toEqual([ADDRESS]);
    const headers = script.requests[0]?.headers ?? {};
    for (const name of ["cookie", "authorization", "referer"])
      expect(headers[name]).toBeUndefined();
  });

  test("a redirect is not followed", async () => {
    const elsewhere = `https://img.ixuecheng.cn/upload/videos/2026/09/${"f".repeat(32)}.mp4`;
    const script = scripted({
      [ADDRESS]: () => new Response(null, { status: 302, headers: { location: elsewhere } }),
      [elsewhere]: () => new Response(clip),
    });
    const work = await workDir("redirect");
    const error = await failure(fetchLesson(platformsOver(script.fetch), work));
    expect(error.code).toBe("download_failed");
    expect(script.requests.map((r) => r.url)).toEqual([ADDRESS]);
    expect(await kept(work)).toEqual([]);
  });

  test.each([401, 403, 404, 410])("HTTP %d means the address has gone stale", async (status) => {
    const script = scripted({ [ADDRESS]: () => new Response("no", { status }) });
    const work = await workDir(`stale-${status}`);
    const error = await failure(fetchLesson(platformsOver(script.fetch), work));
    expect(error.code).toBe("source_unavailable");
    expect(error.detail).toContain("重新提交");
    expect(error.detail).not.toContain("ixuecheng");
    expect(error.detail).not.toContain(STEM);
    expect(script.requests).toHaveLength(1);
  });

  test("a server error is a failed download, not a stale address", async () => {
    const script = scripted({ [ADDRESS]: () => new Response("oops", { status: 502 }) });
    const error = await failure(
      fetchLesson(platformsOver(script.fetch), await workDir("bad-gateway")),
    );
    expect(error.code).toBe("download_failed");
    expect(error.detail).not.toContain("ixuecheng");
  });

  test("a file over the download limit is refused", async () => {
    const script = scripted({
      [ADDRESS]: () =>
        new Response(clip, { headers: { "content-length": String(clip.byteLength) } }),
    });
    const error = await failure(
      fetchLesson(platformsOver(script.fetch, clip.byteLength - 1), await workDir("big")),
    );
    expect(error.code).toBe("media_too_large");
  });

  test("an address that is not a lesson MP4 is refused before any request", async () => {
    const script = scripted({});
    const platforms = platformsOver(script.fetch);
    for (const canonicalUrl of [
      `https://img.ixuecheng.cn/upload/m3u8/2026/09/${STEM}.m3u8`,
      `https://img.ixuecheng.cn/upload/videos/2026/09/${STEM}.key`,
      `https://img.ixuecheng.cn/upload/videos/2026/09/${STEM}.mp4?token=1`,
      `http://img.ixuecheng.cn/upload/videos/2026/09/${STEM}.mp4`,
      `https://cdn.example.org/upload/videos/2026/09/${STEM}.mp4`,
    ]) {
      const error = await failure(
        fetchLesson(platforms, await workDir("refused"), { ...source, canonicalUrl }),
      );
      expect(error.code).toBe("source_unsupported");
    }
    expect(script.requests).toEqual([]);
  });
});
