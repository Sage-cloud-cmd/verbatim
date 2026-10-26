import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RecognizedSource } from "@verbatim/core";
import { JobFailure, xiaoeLiveUrl } from "@verbatim/core";
import { createPlatforms, type PlatformsConfig } from "../index";

// 小鹅通 is never contacted: a real HLS replay is made with ffmpeg in a temporary directory, and
// every request is answered from it by a scripted fetch.

const which = (name: string) =>
  Bun.which(name) ?? Bun.which(name, { PATH: "/opt/homebrew/bin:/usr/local/bin" });
const ffmpeg = which("ffmpeg");
const ffprobe = which("ffprobe");
const signal = new AbortController().signal;

const SECRET = "SIGNED-SECRET-77";
const SEGMENTS = 6;
const page = xiaoeLiveUrl("appezrn4igg1968", "l_692d35fee4b0694ca14f0eed") ?? "";
const source: RecognizedSource = {
  platform: "xiaoe",
  canonicalUrl: page,
  sourceKey: "xiaoe:appezrn4igg1968.h5.xet.pomoho.com:l_692d35fee4b0694ca14f0eed",
};
const BYTE = "v-tos-k.xiaoeknow.com";
const TX = "ttv-tos.xet.tech";
const playlistAt = (host: string) =>
  `https://${host}/lookback/692d/1080p/index.m3u8?sign=${SECRET}&t=66f0&us=abc`;

type Sent = { url: string; headers: Record<string, string>; redirect?: string };

/** How one line answers: the playlist's text, and each segment's status and delay. */
type Line = {
  playlist?: (text: string) => string;
  playlistStatus?: number;
  segment?: (index: number) => { status?: number; delayMs?: number };
};

async function failure(promise: Promise<unknown>): Promise<JobFailure> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof JobFailure) return error;
    throw error;
  }
  throw new Error("expected a failure");
}

describe.skipIf(!ffmpeg || !ffprobe)("downloadEphemeral for a 小鹅通 replay", () => {
  let dir = "";
  let playlist = "";
  const segments: Uint8Array[] = [];
  let logs: string[] = [];
  let logSpy: ReturnType<typeof spyOn> | null = null;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "vb-replay-"));
    const made = Bun.spawnSync([
      ffmpeg ?? "ffmpeg",
      ...["-v", "error", "-y"],
      ...["-f", "lavfi", "-i", `testsrc=s=160x120:r=10:d=${SEGMENTS}`],
      ...["-f", "lavfi", "-i", `sine=f=440:d=${SEGMENTS}`, "-shortest"],
      ...["-c:v", "mpeg2video", "-g", "10", "-c:a", "aac"],
      ...["-f", "hls", "-hls_time", "1", "-hls_playlist_type", "vod"],
      ...["-hls_segment_filename", join(dir, "seg%03d.ts"), join(dir, "list.m3u8")],
    ]);
    expect(made.exitCode).toBe(0);
    // Relative segments, each signed, as the real replay has them.
    playlist = (await readFile(join(dir, "list.m3u8"), "utf8")).replace(
      /^(seg\d+\.ts)$/gm,
      `$1?sign=${SECRET}&t=66f1&us=abc`,
    );
    for (let i = 0; i < SEGMENTS; i++) {
      segments.push(await Bun.file(join(dir, `seg${String(i).padStart(3, "0")}.ts`)).bytes());
    }
    expect(playlist).toContain("#EXT-X-ENDLIST");
    // The whole replay in order, for comparing what came out with.
    await Bun.write(join(dir, "whole.ts"), new Blob(segments));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));
  afterEach(() => {
    logSpy?.mockRestore();
    logSpy = null;
  });

  function scripted(lines: Record<string, Line>) {
    const requests: Sent[] = [];
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      requests.push({
        url: url.toString(),
        headers: Object.fromEntries(new Headers(init?.headers)),
        redirect: init?.redirect,
      });
      const line = lines[url.hostname];
      if (!line) return new Response("missing", { status: 404 });
      if (url.pathname.endsWith(".m3u8")) {
        const status = line.playlistStatus ?? 200;
        if (status !== 200) return new Response("no", { status });
        return new Response(line.playlist ? line.playlist(playlist) : playlist, {
          headers: { "Content-Type": "application/vnd.apple.mpegurl" },
        });
      }
      const index = Number(/seg(\d+)\.ts$/.exec(url.pathname)?.[1]);
      const body = segments[index];
      if (body === undefined) return new Response("missing", { status: 404 });
      const answer = line.segment?.(index) ?? {};
      if (answer.delayMs) await Bun.sleep(answer.delayMs);
      if (answer.status && answer.status !== 200) {
        return new Response("refused", { status: answer.status });
      }
      return new Response(body, { headers: { "Content-Type": "video/MP2T" } });
    }) as unknown as typeof globalThis.fetch;
    return { fetch, requests };
  }

  function platforms(fetch: typeof globalThis.fetch, config: PlatformsConfig = {}) {
    logs = [];
    logSpy = spyOn(console, "log").mockImplementation((line: string) => {
      logs.push(String(line));
    });
    return createPlatforms({
      fetch,
      ffmpegPath: ffmpeg ?? "ffmpeg",
      ffprobePath: ffprobe ?? "ffprobe",
      ...config,
    });
  }

  let n = 0;
  const destDir = () => join(dir, `dest-${n++}`);

  /** The audio packets of a file, as they are (an ADTS stream). */
  function aacOf(path: string): string {
    const out = Bun.spawnSync([
      ffmpeg ?? "ffmpeg",
      ...["-v", "error", "-i", path, "-map", "0:a:0", "-c:a", "copy", "-f", "adts", "pipe:1"],
    ]);
    expect(out.exitCode).toBe(0);
    return new Bun.CryptoHasher("sha256").update(out.stdout).digest("hex");
  }

  async function audioOf(path: string) {
    const probe = Bun.spawnSync([
      ffprobe ?? "ffprobe",
      ...["-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", path],
    ]);
    const parsed = JSON.parse(probe.stdout.toString()) as {
      format: { duration: string };
      streams: { codec_type: string }[];
    };
    return {
      seconds: Math.round(Number(parsed.format.duration)),
      streams: parsed.streams.map((s) => s.codec_type),
    };
  }

  test("reads every segment of the line, in order, and keeps only the sound", async () => {
    // The first segments arrive last: what reaches ffmpeg is still the replay in order.
    const { fetch, requests } = scripted({
      [BYTE]: { segment: (i) => ({ delayMs: i < 2 ? 150 - i * 50 : 0 }) },
    });
    const dest = destDir();
    const file = await platforms(fetch, { replayConcurrency: 4 }).downloadEphemeral(
      source,
      [playlistAt(BYTE)],
      dest,
      signal,
    );
    expect(await audioOf(file.path)).toEqual({ seconds: SEGMENTS, streams: ["audio"] });
    // The sound is copied, not re-encoded: its packets are the replay's, in the replay's order.
    expect(aacOf(file.path)).toEqual(aacOf(join(dir, "whole.ts")));
    expect(await readdir(dest)).toEqual([file.path.split("/").at(-1) ?? ""]);
    expect(requests.length).toBe(1 + SEGMENTS);
    // Nothing but who is asking: no cookie, no Referer, no redirect followed.
    for (const sent of requests) {
      expect(sent.redirect).toBe("manual");
      expect(Object.keys(sent.headers).filter((h) => ["cookie", "referer"].includes(h))).toEqual(
        [],
      );
    }
    expect(logs.join("\n")).not.toContain(SECRET);
    expect(logs.join("\n")).not.toContain(BYTE);
  });

  test.each([
    [
      "a segment on another line",
      (text: string) => text.replace(/^seg001/m, `https://${TX}/lookback/692d/1080p/seg001`),
      "小鹅通回放里有不受信任的分段地址",
    ],
    [
      "a segment over plain http",
      (text: string) => text.replace(/^seg001/m, `http://${BYTE}/lookback/692d/1080p/seg001`),
      "小鹅通回放里有不受信任的分段地址",
    ],
    [
      "encryption",
      (text: string) =>
        text.replace("#EXT-X-TARGETDURATION", '#EXT-X-KEY:METHOD=AES-128,URI="k.key"\n$&'),
      "这种小鹅通回放格式还不支持",
    ],
    [
      "a list without its end",
      (text: string) => text.replace("#EXT-X-ENDLIST", ""),
      "小鹅通回放列表不完整（直播可能还没结束）",
    ],
    [
      "a master playlist",
      () => "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8\n#EXT-X-ENDLIST\n",
      "这种小鹅通回放格式还不支持",
    ],
  ])("refuses %s, and tries no other line", async (_name, edit, detail) => {
    const { fetch, requests } = scripted({ [BYTE]: { playlist: edit }, [TX]: {} });
    const error = await failure(
      platforms(fetch).downloadEphemeral(
        source,
        [playlistAt(BYTE), playlistAt(TX)],
        destDir(),
        signal,
      ),
    );
    expect({ code: error.code, detail: error.detail }).toEqual({
      code: "source_unsupported",
      detail,
    });
    expect(requests.map((sent) => new URL(sent.url).pathname.endsWith(".m3u8"))).toEqual([true]);
  });

  test("an expired segment fails the download as expired, without the address", async () => {
    const { fetch } = scripted({ [BYTE]: { segment: (i) => ({ status: i === 3 ? 403 : 200 }) } });
    const dest = destDir();
    const error = await failure(
      platforms(fetch).downloadEphemeral(source, [playlistAt(BYTE)], dest, signal),
    );
    expect(error.code).toBe("source_unavailable");
    const said = `${error.message} ${error.detail} ${logs.join("\n")}`;
    expect(said).not.toContain(SECRET);
    expect(said).not.toContain("sign=");
    expect(await readdir(dest)).toEqual([]);
  });

  test("stops once the line has sent more than the byte limit", async () => {
    const { fetch } = scripted({ [BYTE]: {} });
    const limit = segments.slice(0, 3).reduce((sum, s) => sum + s.byteLength, 0);
    const dest = destDir();
    const error = await failure(
      platforms(fetch, { maxReplayBytes: limit }).downloadEphemeral(
        source,
        [playlistAt(BYTE)],
        dest,
        signal,
      ),
    );
    expect(error.code).toBe("media_too_large");
    expect(await readdir(dest)).toEqual([]);
  });

  test("a line that cannot be had gives way to the next, which starts from scratch", async () => {
    const { fetch, requests } = scripted({
      [BYTE]: { segment: (i) => ({ status: i === 4 ? 410 : 200 }) },
      [TX]: {},
    });
    const dest = destDir();
    const file = await platforms(fetch).downloadEphemeral(
      source,
      [playlistAt(BYTE), playlistAt(TX)],
      dest,
      signal,
    );
    expect(await audioOf(file.path)).toEqual({ seconds: SEGMENTS, streams: ["audio"] });
    // Only the finished file: the first line's half-done one is gone.
    expect(await readdir(dest)).toEqual([file.path.split("/").at(-1) ?? ""]);
    const second = requests.filter((sent) => new URL(sent.url).hostname === TX);
    expect(second.length).toBe(1 + SEGMENTS);
  });

  test("sound shorter than the playlist says is refused as incomplete", async () => {
    const { fetch } = scripted({
      [BYTE]: { playlist: (text) => text.replace("#EXTINF:1.000000,", "#EXTINF:20.000000,") },
    });
    const dest = destDir();
    const error = await failure(
      platforms(fetch).downloadEphemeral(source, [playlistAt(BYTE)], dest, signal),
    );
    expect({ code: error.code, detail: error.detail }).toEqual({
      code: "download_failed",
      detail: "小鹅通回放音频不完整",
    });
    expect(await readdir(dest)).toEqual([]);
  });
});
