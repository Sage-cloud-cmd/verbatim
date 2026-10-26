import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RecognizedSource } from "@verbatim/core";
import { JobFailure, xiaoeLiveUrl } from "@verbatim/core";
import { createPlatforms, type PlatformsConfig } from "../index";

// 小鹅通 is never contacted: real HLS replays are made with ffmpeg in a temporary directory, and
// every request is answered from them by a scripted fetch.

const which = (name: string) =>
  Bun.which(name) ?? Bun.which(name, { PATH: "/opt/homebrew/bin:/usr/local/bin" });
const ffmpeg = which("ffmpeg");
const ffprobe = which("ffprobe");
const signal = new AbortController().signal;

const SECRET = "SIGNED-SECRET-77";
const page = xiaoeLiveUrl("appezrn4igg1968", "l_692d35fee4b0694ca14f0eed") ?? "";
const source: RecognizedSource = {
  platform: "xiaoe",
  canonicalUrl: page,
  sourceKey: "xiaoe:appezrn4igg1968.h5.xet.pomoho.com:l_692d35fee4b0694ca14f0eed",
};
const BYTE = "v-tos-k.xiaoeknow.com";
const BYTE_VOD = "btt-vod.xiaoeknow.com";
const TX = "ttv-tos.xet.tech";
const JOINED = "live-ex-speed.xiaoeknow.com";
const playlistAt = (host: string) =>
  `https://${host}/lookback/692d/1080p/index.m3u8?sign=${SECRET}&t=66f0&us=abc`;
const signed = (name: string) => `${name}?sign=${SECRET}&t=66f1&us=abc`;

/**
 * Two recordings, each its own HLS with timestamps from 0, as a joined replay has them: `a` is
 * 6 s at 44.1 kHz, silent for its first 2 s and loud after; `b` is 3 s at 48 kHz, loud for 2 s
 * and silent for its last. Which seconds are loud shows the order the sound came out in.
 */
const CLIPS = {
  a: { seconds: 6, rate: 44_100, loud: "between(t,2,6)" },
  b: { seconds: 3, rate: 48_000, loud: "lt(t,2)" },
} as const;
const A_LOUDNESS = "..####";
const B_LOUDNESS = "##.";

type Sent = { url: string; headers: Record<string, string>; redirect?: string };

/** How one host answers: the playlist's text, and each segment's (by file name) status and delay. */
type Host = {
  playlist?: string;
  playlistStatus?: number;
  segment?: (name: string) => { status?: number; delayMs?: number };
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
  /** Each clip's playlist entries: `#EXTINF` line and segment file name. */
  const entries: Record<string, { extinf: string; name: string }[]> = {};
  const files = new Map<string, Uint8Array>();
  let logs: string[] = [];
  let logSpy: ReturnType<typeof spyOn> | null = null;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "vb-replay-"));
    for (const [clip, { seconds, rate, loud }] of Object.entries(CLIPS)) {
      const made = Bun.spawnSync([
        ffmpeg ?? "ffmpeg",
        ...["-v", "error", "-y"],
        ...["-f", "lavfi", "-i", `testsrc=s=160x120:r=10:d=${seconds}`],
        ...["-f", "lavfi", "-i", `aevalsrc='0.5*${loud}*sin(2*PI*440*t)':s=${rate}:d=${seconds}`],
        ...["-c:v", "mpeg2video", "-g", "10", "-c:a", "aac", "-ar", String(rate)],
        ...["-f", "hls", "-hls_time", "1", "-hls_playlist_type", "vod"],
        ...["-hls_segment_filename", join(dir, `${clip}%03d.ts`), join(dir, `${clip}.m3u8`)],
      ]);
      expect(made.exitCode).toBe(0);
      const text = await readFile(join(dir, `${clip}.m3u8`), "utf8");
      const found = [...text.matchAll(/^(#EXTINF:[^\n]*)\n(\S+\.ts)$/gm)].map((m) => ({
        extinf: m[1] ?? "",
        name: m[2] ?? "",
      }));
      expect(found.length).toBe(seconds);
      entries[clip] = found;
      for (const { name } of found) files.set(name, await Bun.file(join(dir, name)).bytes());
    }
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));
  afterEach(() => {
    logSpy?.mockRestore();
    logSpy = null;
  });

  /** A finished playlist of `a`'s segments, relative and signed, as a line's own host has it. */
  function plain(edit: (text: string) => string = (text) => text): string {
    const lines = (entries.a ?? []).map(({ extinf, name }) => `${extinf}\n${signed(name)}`);
    return edit(
      [
        "#EXTM3U",
        "#EXT-X-VERSION:3",
        "#EXT-X-TARGETDURATION:1",
        "#EXT-X-PLAYLIST-TYPE:VOD",
        ...lines,
        "#EXT-X-ENDLIST",
        "",
      ].join("\n"),
    );
  }

  /**
   * A joined replay, as the joining service has it: `a` on the byte line's CDN, then a join, then
   * `b` from its VOD host, every segment absolute.
   */
  function joined(extinf: (clip: string, line: string) => string = (_c, line) => line): string {
    const part = (clip: "a" | "b", host: string) =>
      (entries[clip] ?? []).map(
        ({ extinf: line, name }) =>
          `${extinf(clip, line)}\nhttps://${host}/lookback/692d/${signed(name)}`,
      );
    return [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      "#EXT-X-TARGETDURATION:1",
      "#EXT-X-PLAYLIST-TYPE:VOD",
      ...part("a", BYTE),
      "#EXT-X-DISCONTINUITY",
      ...part("b", BYTE_VOD),
      "#EXT-X-ENDLIST",
      "",
    ].join("\n");
  }

  function scripted(hosts: Record<string, Host>) {
    const requests: Sent[] = [];
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      requests.push({
        url: url.toString(),
        headers: Object.fromEntries(new Headers(init?.headers)),
        redirect: init?.redirect,
      });
      const host = hosts[url.hostname];
      if (!host) return new Response("missing", { status: 404 });
      if (url.pathname.endsWith(".m3u8")) {
        const status = host.playlistStatus ?? 200;
        if (status !== 200 || host.playlist === undefined) return new Response("no", { status });
        return new Response(host.playlist, {
          headers: { "Content-Type": "application/vnd.apple.mpegurl" },
        });
      }
      const name = url.pathname.split("/").at(-1) ?? "";
      const body = files.get(name);
      if (body === undefined) return new Response("missing", { status: 404 });
      const answer = host.segment?.(name) ?? {};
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

  /**
   * The finished file: its format, streams and length, and which of its seconds are loud (`#`) or
   * silent (`.`), judged on the middle of each second.
   */
  function heard(path: string) {
    const probe = Bun.spawnSync([
      ffprobe ?? "ffprobe",
      ...["-v", "error", "-show_entries", "format=format_name,duration", "-of", "json"],
      ...["-show_entries", "stream=codec_type,sample_rate,channels", path],
    ]);
    const parsed = JSON.parse(probe.stdout.toString()) as {
      format: { format_name: string; duration: string };
      streams: { codec_type: string; sample_rate: string; channels: number }[];
    };
    const pcm = Bun.spawnSync([
      ffmpeg ?? "ffmpeg",
      ...["-v", "error", "-i", path, "-ac", "1", "-ar", "8000", "-f", "s16le", "pipe:1"],
    ]).stdout;
    const samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 2));
    const seconds = Math.round(Number(parsed.format.duration));
    let loudness = "";
    for (let s = 0; s < seconds; s++) {
      let peak = 0;
      for (let i = s * 8000 + 2000; i < s * 8000 + 6000 && i < samples.length; i++) {
        peak = Math.max(peak, Math.abs(samples[i] ?? 0));
      }
      loudness += peak > 3000 ? "#" : ".";
    }
    return {
      format: parsed.format.format_name,
      streams: parsed.streams.map((s) => `${s.codec_type} ${s.sample_rate} ${s.channels}`),
      seconds,
      loudness,
    };
  }

  test("reads every segment of the line, in order, and keeps only the sound", async () => {
    // The first segments arrive last: what reaches ffmpeg is still the replay in order.
    const { fetch, requests } = scripted({
      [BYTE]: {
        playlist: plain(),
        segment: (name) => ({ delayMs: name === "a000.ts" ? 150 : name === "a001.ts" ? 100 : 0 }),
      },
    });
    const dest = destDir();
    const file = await platforms(fetch, { replayConcurrency: 4 }).downloadEphemeral(
      source,
      [playlistAt(BYTE)],
      dest,
      signal,
    );
    // What the worker's normalizeAudio writes: 16 kHz mono MP3, nothing else.
    expect(heard(file.path)).toEqual({
      format: "mp3",
      streams: ["audio 16000 1"],
      seconds: 6,
      loudness: A_LOUDNESS,
    });
    expect(await readdir(dest)).toEqual([file.path.split("/").at(-1) ?? ""]);
    expect(requests.length).toBe(1 + 6);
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

  test("a joined replay: each recording on its own, then one after the other", async () => {
    const { fetch } = scripted({
      [JOINED]: { playlist: joined() },
      [BYTE]: {},
      [BYTE_VOD]: {},
    });
    const dest = destDir();
    const file = await platforms(fetch, { replayConcurrency: 4 }).downloadEphemeral(
      source,
      [playlistAt(JOINED)],
      dest,
      signal,
    );
    expect(heard(file.path)).toEqual({
      format: "mp3",
      streams: ["audio 16000 1"],
      seconds: 9,
      loudness: A_LOUDNESS + B_LOUDNESS,
    });
    expect(await readdir(dest)).toEqual([file.path.split("/").at(-1) ?? ""]);
    // The line is named by its segments' hosts, never the joining service.
    expect(logs.join("\n")).toContain("from the byte line");
  });

  test("a recording that came out shorter than its stretch of the playlist says is refused", async () => {
    // In all, the playlist adds up; only each recording's own share does not.
    const { fetch } = scripted({
      [JOINED]: {
        playlist: joined((clip) => `#EXTINF:${clip === "a" ? "0.000" : "3.000"},`),
      },
      [BYTE]: {},
      [BYTE_VOD]: {},
    });
    const dest = destDir();
    const error = await failure(
      platforms(fetch).downloadEphemeral(source, [playlistAt(JOINED)], dest, signal),
    );
    expect({ code: error.code, detail: error.detail }).toEqual({
      code: "download_failed",
      detail: "小鹅通回放音频不完整",
    });
    expect(await readdir(dest)).toEqual([]);
  });

  const UNSUPPORTED = "这种小鹅通回放格式还不支持";
  const UNTRUSTED = "小鹅通回放里有不受信任的分段地址";
  test.each([
    [
      "a segment off the replay hosts",
      BYTE,
      () => plain((text) => text.replace(/^a001\.ts/m, "https://evil.example/lookback/a001.ts")),
      UNTRUSTED,
    ],
    [
      "a segment over plain http",
      BYTE,
      () =>
        plain((text) => text.replace(/^a001\.ts/m, `http://${BYTE}/lookback/692d/1080p/a001.ts`)),
      UNTRUSTED,
    ],
    // Relative to the joining service is on the joining service, which serves no segments.
    ["relative segments on the joining service", JOINED, () => plain(), UNTRUSTED],
    [
      "encryption",
      BYTE,
      () =>
        plain((text) =>
          text.replace("#EXT-X-TARGETDURATION", '#EXT-X-KEY:METHOD=AES-128,URI="k.key"\n$&'),
        ),
      UNSUPPORTED,
    ],
    [
      "a list without its end",
      BYTE,
      () => plain((text) => text.replace("#EXT-X-ENDLIST", "")),
      "小鹅通回放列表不完整（直播可能还没结束）",
    ],
    [
      "a master playlist",
      BYTE,
      () => "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow.m3u8\n#EXT-X-ENDLIST\n",
      UNSUPPORTED,
    ],
  ])("refuses %s, and tries no other line", async (_name, host, playlist, detail) => {
    const { fetch, requests } = scripted({
      [host]: { playlist: playlist() },
      [TX]: { playlist: plain() },
    });
    const error = await failure(
      platforms(fetch).downloadEphemeral(
        source,
        [playlistAt(host), playlistAt(TX)],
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
    const { fetch } = scripted({
      [BYTE]: {
        playlist: plain(),
        segment: (name) => ({ status: name === "a003.ts" ? 403 : 200 }),
      },
    });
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
    const { fetch } = scripted({ [BYTE]: { playlist: plain() } });
    const limit = ["a000.ts", "a001.ts", "a002.ts"].reduce(
      (sum, name) => sum + (files.get(name)?.byteLength ?? 0),
      0,
    );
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
      [BYTE]: {
        playlist: plain(),
        segment: (name) => ({ status: name === "a004.ts" ? 410 : 200 }),
      },
      [TX]: { playlist: plain() },
    });
    const dest = destDir();
    const file = await platforms(fetch).downloadEphemeral(
      source,
      [playlistAt(BYTE), playlistAt(TX)],
      dest,
      signal,
    );
    expect(heard(file.path).loudness).toBe(A_LOUDNESS);
    // Only the finished file: the first line's half-done one is gone.
    expect(await readdir(dest)).toEqual([file.path.split("/").at(-1) ?? ""]);
    const second = requests.filter((sent) => new URL(sent.url).hostname === TX);
    expect(second.length).toBe(1 + 6);
  });

  test("sound shorter than the playlist says is refused as incomplete", async () => {
    const { fetch } = scripted({
      [BYTE]: {
        playlist: plain((text) => text.replace("#EXTINF:1.000000,", "#EXTINF:20.000000,")),
      },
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
