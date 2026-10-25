import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataPaths, latestSelfTest, recordSelfTest } from "@verbatim/db";
import { selfTest, startUpSelfTest } from "./self-test";

const which = (name: string) =>
  Bun.which(name) ?? Bun.which(name, { PATH: "/opt/homebrew/bin:/usr/local/bin" });
const ffmpeg = which("ffmpeg");
const ffprobe = which("ffprobe");

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "verbatim-self-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A 16 kHz mono 16-bit WAV of `ms` milliseconds, each sample from `sample`. */
function wav(ms: number, sample: (i: number) => number): string {
  const count = Math.round(ms * 16);
  const out = new Uint8Array(44 + count * 2);
  const view = new DataView(out.buffer);
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) out[at + i] = text.charCodeAt(i);
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + count * 2, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) view.setInt16(44 + i * 2, sample(i), true);
  const path = join(dir, `clip-${ms}.wav`);
  writeFileSync(path, out);
  return path;
}

describe.skipIf(!ffmpeg || !ffprobe)("the worker's self-test, with ffmpeg", () => {
  const tools = () => ({ ffmpegPath: ffmpeg ?? "", ffprobePath: ffprobe ?? "" });

  test("passes on the clip that ships with the code, without a single request leaving", async () => {
    const network = spyOn(globalThis, "fetch").mockImplementation((() => {
      throw new Error("the self-test went out to the network");
    }) as unknown as typeof fetch);
    try {
      const workDir = join(dir, "work");
      const outcome = await selfTest({ ...tools(), workDir });
      expect(outcome).toMatchObject({ ok: true, detail: null });
      expect(network).not.toHaveBeenCalled();
      expect(existsSync(workDir)).toBe(false);
    } finally {
      network.mockRestore();
    }
  });

  test("fails when its half of a transcription would fail", async () => {
    const run = (clipPath: string, extra: Partial<Parameters<typeof selfTest>[0]> = {}) =>
      selfTest({ ...tools(), workDir: join(dir, "work"), clipPath, ...extra });
    // Nothing but silence: no chunk to send, nothing recognised.
    const silence = wav(3_000, () => 0);
    expect(await run(silence)).toMatchObject({ ok: false });
    // Too short to have been the clip it was given.
    const blip = wav(400, (i) => Math.round(8_000 * Math.sin(i / 4)));
    expect(await run(blip)).toMatchObject({ ok: false });
    // Not media at all, and a missing ffmpeg.
    const text = join(dir, "notes.wav");
    writeFileSync(text, "这不是音频");
    expect(await run(text)).toMatchObject({ ok: false });
    expect(
      (await selfTest({ ...tools(), ffmpegPath: join(dir, "no-ffmpeg"), workDir: join(dir, "w") }))
        .ok,
    ).toBe(false);
  });
});

test("at start-up the outcome is kept for /api/health; with the offline fakes an old one is removed", async () => {
  const paths = dataPaths(join(dir, "data"));
  const lines: string[] = [];
  const outcome = await startUpSelfTest({
    paths,
    env: { VERBATIM_FFMPEG: join(dir, "no-ffmpeg") },
    log: (line) => lines.push(line),
  });
  expect(outcome?.ok).toBe(false);
  expect(latestSelfTest(paths)).toEqual(outcome);
  expect(lines.join("\n")).toContain("self-test FAILED");

  recordSelfTest(paths, { ok: true, at: 1, ms: 1, detail: null });
  expect(await startUpSelfTest({ paths, env: { VERBATIM_FAKE_PLATFORMS: "1" } })).toBeNull();
  expect(latestSelfTest(paths)).toBeNull();
});
