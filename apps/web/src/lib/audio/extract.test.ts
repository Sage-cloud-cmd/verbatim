import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { audioFileName, readSound } from "./extract";
import { isMp4Video, prepareUpload } from "./prepare";

const ffmpeg =
  Bun.which("ffmpeg") ?? Bun.which("ffmpeg", { PATH: "/opt/homebrew/bin:/usr/local/bin" });
const ffprobe =
  Bun.which("ffprobe") ?? Bun.which("ffprobe", { PATH: "/opt/homebrew/bin:/usr/local/bin" });

type Stream = { codec_type: string; codec_name: string; disposition?: { attached_pic: number } };

// Real files from ffmpeg, checked with ffprobe: a cut that looks fine in code but writes a file the
// server cannot read fails silently, on someone's phone, after a long upload.
describe.skipIf(!ffmpeg || !ffprobe)("cutting the sound out of a video in the browser", () => {
  let dir = "";
  const signal = new AbortController().signal;

  function make(name: string, args: string[]) {
    const made = Bun.spawnSync([ffmpeg ?? "", "-v", "error", "-y", ...args, join(dir, name)]);
    expect(made.exitCode).toBe(0);
  }
  const picture = ["-f", "lavfi", "-i", "testsrc=size=320x240:rate=30"];
  const tone = ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100"];
  const h264 = ["-c:v", "libx264", "-pix_fmt", "yuv420p"];

  async function open(name: string, type: string): Promise<File> {
    return new File([await Bun.file(join(dir, name)).arrayBuffer()], name, { type });
  }

  async function probe(file: File) {
    const path = join(dir, `probe-${crypto.randomUUID()}.m4a`);
    await Bun.write(path, file);
    const result = Bun.spawnSync([
      ffprobe ?? "",
      ...["-v", "error", "-show_entries", "stream=codec_type,codec_name:stream_disposition"],
      ...["-show_entries", "format=duration", "-of", "json", path],
    ]);
    expect(result.exitCode).toBe(0);
    const json = JSON.parse(result.stdout.toString()) as {
      streams: Stream[];
      format: { duration: string };
    };
    return { streams: json.streams, duration: Number(json.format.duration) };
  }

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "vb-web-audio-"));
    make("talk.mp4", [...picture, ...tone, "-t", "3", ...h264, "-c:a", "aac", "-shortest"]);
    make("talk.mov", [...picture, ...tone, "-t", "2", ...h264, "-c:a", "aac", "-shortest"]);
    make("mute.mp4", [...picture, "-t", "2", ...h264]);
    make("opus.mp4", [...picture, ...tone, "-t", "2", ...h264, "-c:a", "libopus", "-shortest"]);
    make("cover.jpg", [...picture, "-frames:v", "1"]);
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  test("MP4 and MOV come out as one AAC stream of the same length, without the picture", async () => {
    for (const [name, type, seconds] of [
      ["talk.mp4", "video/mp4", 3],
      ["talk.mov", "video/quicktime", 2],
    ] as const) {
      const video = await open(name, type);
      const progress: number[] = [];
      const sound = await readSound(video, {
        extract: true,
        signal,
        onProgress: (p) => progress.push(p),
      });
      if (sound.kind !== "audio") throw new Error(`${name}: ${sound.kind}`);
      expect(sound.file.name).toBe(name.replace(/\.\w+$/, ".m4a"));
      expect(sound.file.type).toBe("audio/mp4");
      expect(sound.file.size).toBeLessThan(video.size);
      const out = await probe(sound.file);
      expect(out.streams.map((s) => `${s.codec_type}:${s.codec_name}`)).toEqual(["audio:aac"]);
      expect(Math.abs(out.duration - seconds)).toBeLessThan(0.1);
      expect(progress.at(-1)).toBe(100);
      expect(progress).toEqual([...progress].sort((a, b) => a - b));
    }
  });

  test("a video without a sound track is silent, whether or not it would be cut", async () => {
    const video = await open("mute.mp4", "video/mp4");
    expect((await readSound(video, { extract: true, signal })).kind).toBe("silent");
    expect((await readSound(video, { extract: false, signal })).kind).toBe("silent");
  });

  test("other codecs and containers are left for the server", async () => {
    const opus = await readSound(await open("opus.mp4", "video/mp4"), { extract: true, signal });
    expect(opus.kind).toBe("keep");
    const notMp4 = new File([new Uint8Array(4096).fill(7)], "clip.mp4", { type: "video/mp4" });
    expect((await readSound(notMp4, { extract: true, signal })).kind).toBe("keep");
  });

  test("a cover is embedded as the attached picture the server takes covers from", async () => {
    const jpeg = new Uint8Array(await Bun.file(join(dir, "cover.jpg")).arrayBuffer());
    let asked = 0;
    const sound = await readSound(await open("talk.mp4", "video/mp4"), {
      extract: true,
      signal,
      cover: async (duration) => {
        asked = duration;
        return jpeg;
      },
    });
    if (sound.kind !== "audio") throw new Error(sound.kind);
    expect(Math.abs(asked - 3)).toBeLessThan(0.1);
    const out = await probe(sound.file);
    expect(out.streams.map((s) => `${s.codec_type}:${s.codec_name}`)).toEqual([
      "audio:aac",
      "video:mjpeg",
    ]);
    expect(out.streams[1]?.disposition?.attached_pic).toBe(1);
  });

  test("cancelling stops the cut", async () => {
    const abort = new AbortController();
    const cut = readSound(await open("talk.mp4", "video/mp4"), {
      extract: true,
      signal: abort.signal,
      onProgress: (p) => {
        if (p >= 10) abort.abort();
      },
    });
    await expect(cut).rejects.toThrow("已取消");
  });

  test("only big MP4/MOV videos are cut; silent ones are stopped; the rest go up as they are", async () => {
    const options = { signal, onExtracting: () => {} };
    const small = await open("talk.mp4", "video/mp4");
    expect(await prepareUpload(small, options)).toEqual({
      kind: "upload",
      file: small,
      from: null,
    });

    const big = await prepareUpload(small, { ...options, extractAbove: 1024 });
    if (big.kind !== "upload") throw new Error(big.kind);
    expect(big.file.name).toBe("talk.m4a");
    expect(big.from).toBe(small.size);

    const mute = await open("mute.mp4", "video/mp4");
    expect((await prepareUpload(mute, options)).kind).toBe("silent");

    const opus = await open("opus.mp4", "video/mp4");
    const kept = await prepareUpload(opus, { ...options, extractAbove: 1024 });
    expect(kept).toEqual({ kind: "upload", file: opus, from: null });
  });
});

test("phone recordings count as MP4/MOV, also when the browser gives no type", () => {
  expect(isMp4Video({ name: "IMG_0412.MOV", type: "video/quicktime" })).toBe(true);
  expect(isMp4Video({ name: "抖音保存.mp4", type: "video/mp4" })).toBe(true);
  expect(isMp4Video({ name: "ScreenRecording.MOV", type: "" })).toBe(true);
  expect(isMp4Video({ name: "lecture.webm", type: "video/webm" })).toBe(false);
  expect(isMp4Video({ name: "voice.m4a", type: "audio/mp4" })).toBe(false);
});

test("the uploaded sound keeps the video's name", () => {
  expect(audioFileName("课程录屏 3.MOV")).toBe("课程录屏 3.m4a");
  expect(audioFileName("ScreenRecording_10-04-2026.mp4")).toBe("ScreenRecording_10-04-2026.m4a");
  expect(audioFileName(".mp4")).toBe("audio.m4a");
});
