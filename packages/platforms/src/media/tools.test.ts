import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JobFailure } from "@verbatim/core";
import { prepareAudio } from "./prepare";
import { detectSilences } from "./tools";

const ffmpeg =
  Bun.which("ffmpeg") ?? Bun.which("ffmpeg", { PATH: "/opt/homebrew/bin:/usr/local/bin" });
const ffprobe =
  Bun.which("ffprobe") ?? Bun.which("ffprobe", { PATH: "/opt/homebrew/bin:/usr/local/bin" });
const tools = { ffmpeg: ffmpeg ?? "ffmpeg", ffprobe: ffprobe ?? "ffprobe" };
const signal = new AbortController().signal;

async function failureCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return error instanceof JobFailure ? error.code : String(error);
  }
}

// Real ffmpeg on tiny generated audio: the command lines are where a typo breaks things silently.
describe.skipIf(!ffmpeg || !ffprobe)("ffmpeg pipeline", () => {
  let dir = "";
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "vb-media-"));
    // 2 s tone, 1 s silence, 2 s tone, as 44.1 kHz stereo WAV.
    const graph =
      "sine=f=440:d=2:r=44100[a];anullsrc=r=44100:cl=mono:d=1[b];sine=f=660:d=2:r=44100[c];" +
      "[a][b][c]concat=n=3:v=0:a=1,aformat=channel_layouts=stereo[out]";
    const made = Bun.spawnSync([
      tools.ffmpeg,
      "-v",
      "error",
      "-filter_complex",
      graph,
      "-map",
      "[out]",
      join(dir, "in.wav"),
    ]);
    expect(made.exitCode).toBe(0);
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  test("normalises to 16 kHz mono MP3 and finds the pause", async () => {
    const work = join(dir, "job");
    await Bun.write(join(work, ".keep"), "");
    const audio = await prepareAudio(tools, join(dir, "in.wav"), work, 60_000, signal);
    expect(audio.audioPath).toBe(join(work, "audio.mp3"));
    expect(Math.abs(audio.durationMs - 5_000)).toBeLessThan(100);
    const probe = Bun.spawnSync([
      tools.ffprobe,
      ...[
        "-v",
        "error",
        "-show_entries",
        "stream=codec_name,sample_rate,channels",
        "-of",
        "csv=p=0",
      ],
      audio.audioPath,
    ]);
    expect(probe.stdout.toString().trim()).toBe("mp3,16000,1");
    const silences = await detectSilences(tools, audio.audioPath, audio.durationMs, signal);
    expect(silences.silent).toHaveLength(1);
    expect(Math.abs((silences.silent[0]?.startMs ?? 0) - 2_000)).toBeLessThan(100);
    expect(Math.abs((silences.silent[0]?.endMs ?? 0) - 3_000)).toBeLessThan(100);
    // The looser detectors report under their own names. The tones are about -21 dBFS: louder
    // than `quiet` allows, so it hears only the pause; softer than `soft` asks, so it hears all.
    expect(silences.quiet).toHaveLength(1);
    expect(Math.abs((silences.quiet[0]?.startMs ?? 0) - 2_000)).toBeLessThan(100);
    expect(silences.soft).toHaveLength(1);
    expect(silences.soft[0]?.startMs).toBeLessThan(100);
    expect(silences.soft[0]?.endMs).toBeGreaterThan(4_900);
    // The pause is digital silence: dead, too.
    expect(silences.dead).toHaveLength(1);
    expect(Math.abs((silences.dead[0]?.startMs ?? 0) - 2_000)).toBeLessThan(100);
    expect(Math.abs((silences.dead[0]?.endMs ?? 0) - 3_000)).toBeLessThan(100);
  });

  test("a recording quieter than a pause is 'silent' throughout; only a real gap in it is dead", async () => {
    // Tones 20 dB down (peaking near -38 dBFS, under the level of a pause), with a gap of 0.4 s
    // and one of 1 s.
    const tone = (name: string, hz: number) => `sine=f=${hz}:d=2:r=44100[${name}]`;
    const gap = (name: string, seconds: number) => `anullsrc=r=44100:cl=mono:d=${seconds}[${name}]`;
    const graph =
      `${tone("a", 440)};${gap("b", 0.4)};${tone("c", 660)};${gap("d", 1)};${tone("e", 440)};` +
      "[a][b][c][d][e]concat=n=5:v=0:a=1,volume=-20dB[out]";
    const made = Bun.spawnSync([
      tools.ffmpeg,
      ...["-v", "error", "-filter_complex", graph, "-map", "[out]", join(dir, "hushed.wav")],
    ]);
    expect(made.exitCode).toBe(0);
    const work = join(dir, "hushed");
    await Bun.write(join(work, ".keep"), "");
    const audio = await prepareAudio(tools, join(dir, "hushed.wav"), work, 60_000, signal);
    const silences = await detectSilences(tools, audio.audioPath, audio.durationMs, signal);
    expect(silences.silent).toHaveLength(1);
    expect(silences.silent[0]?.startMs).toBeLessThan(100);
    expect(silences.silent[0]?.endMs).toBeGreaterThan(7_300);
    // Not the tones, and not the gap shorter than half a second.
    expect(silences.dead).toHaveLength(1);
    expect(Math.abs((silences.dead[0]?.startMs ?? 0) - 4_400)).toBeLessThan(100);
    expect(Math.abs((silences.dead[0]?.endMs ?? 0) - 5_400)).toBeLessThan(100);
  });

  test("audio that already is normalised is used as it is, whatever it is called; anything else is encoded", async () => {
    const work = (name: string) => join(dir, name);
    for (const name of ["first", "again", "other"]) await Bun.write(join(work(name), ".keep"), "");
    const bytes = (path: string) => Bun.file(path).bytes();
    const first = await prepareAudio(tools, join(dir, "in.wav"), work("first"), 60_000, signal);

    // What a job kept, read by the next one under a name that says nothing: not encoded again
    // (a second pass through the encoder never gives the same bytes back).
    const kept = join(dir, "kept.m4a");
    await Bun.write(kept, Bun.file(first.audioPath));
    const again = await prepareAudio(tools, kept, work("again"), 60_000, signal);
    expect(again.audioPath).toBe(join(work("again"), "audio.mp3"));
    expect(again.durationMs).toBe(first.durationMs);
    expect(await bytes(again.audioPath)).toEqual(await bytes(kept));
    // The job's copy does not go away with the file it came from.
    await rm(kept);
    expect((await bytes(again.audioPath)).byteLength).toBeGreaterThan(10_000);

    // MP3s that only come close, named like the real thing: each differs from normalised audio
    // in one respect (bitrate, sample rate, channels). All come out as 16 kHz mono at 64 kbps.
    for (const shape of [
      ["-ac", "1", "-ar", "16000", "-b:a", "32k"],
      ["-ac", "1", "-ar", "44100", "-b:a", "64k"],
      ["-ac", "2", "-ar", "16000", "-b:a", "64k"],
    ]) {
      const foreign = join(dir, "audio.mp3");
      const encode = ["-v", "error", "-y", "-i", join(dir, "in.wav"), ...shape];
      const made = Bun.spawnSync([tools.ffmpeg, ...encode, "-c:a", "libmp3lame", foreign]);
      expect(made.exitCode).toBe(0);
      const other = await prepareAudio(tools, foreign, work("other"), 60_000, signal);
      const probe = Bun.spawnSync([
        tools.ffprobe,
        ...["-v", "error", "-show_entries", "stream=codec_name,sample_rate,channels,bit_rate"],
        ...["-of", "csv=p=0", other.audioPath],
      ]);
      expect(probe.stdout.toString().trim()).toBe("mp3,16000,1,64000");
    }
  });

  test("rejects files that are not media, and media over the length limit", async () => {
    await writeFile(join(dir, "fake.mp4"), "<html>not media</html>");
    expect(await failureCode(prepareAudio(tools, join(dir, "fake.mp4"), dir, 60_000, signal))).toBe(
      "source_unsupported",
    );
    expect(await failureCode(prepareAudio(tools, join(dir, "in.wav"), dir, 4_000, signal))).toBe(
      "media_too_long",
    );
  });
});
