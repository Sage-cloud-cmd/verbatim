/**
 * Manual run against the real Douyin: a link, or the whole share text → the work it names → its
 * sound, fetched exactly as the worker does. Not part of `bun run check`: it needs the network,
 * and every run is one real detail request and one download. No keys are needed.
 *
 *   bun packages/platforms/scripts/smoke-douyin.ts '<抖音链接或整段分享文字>'
 *
 * Prints the canonical address that was recognised, the title, the length, the size of the audio,
 * whether a cover was taken, and how long each step took; on failure the `JobFailure`'s code and
 * detail. Never a media address. Optional: FFMPEG_PATH, FFPROBE_PATH. The work directory is made
 * under the system's temporary directory and removed at the end, whatever happened.
 */
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { formatTimestamp, JobFailure } from "@verbatim/core";
import { createPlatforms } from "../src/index";

const input = process.argv[2];
if (!input) {
  console.error("usage: bun packages/platforms/scripts/smoke-douyin.ts '<抖音链接或整段分享文字>'");
  process.exit(2);
}

const platforms = createPlatforms({
  ffmpegPath: process.env.FFMPEG_PATH ?? "ffmpeg",
  ffprobePath: process.env.FFPROBE_PATH ?? "ffprobe",
});
const signal = AbortSignal.timeout(30 * 60_000);
const step = (name: string) => console.log(`\n== ${name}`);
const took = (started: number) => `${((Date.now() - started) / 1000).toFixed(1)} 秒`;

/** A bug's name and message, with anything shaped like an address cut out of it. */
function unexpected(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return text.replace(/https?:\/\/\S+/gi, "（地址已隐去）");
}

const workDir = await mkdtemp(join(tmpdir(), "verbatim-smoke-douyin-"));
try {
  step("recognize");
  let started = Date.now();
  const source = await platforms.recognize(input, signal);
  console.log(`耗时：${took(started)}`);
  if (source === null) {
    console.log("没有认出可以转录的链接");
    process.exitCode = 1;
  } else if (source.platform !== "douyin") {
    // Another platform's canonical address may itself be a media address: only its name.
    console.log(`认出的是 ${source.platform}，不是抖音`);
    process.exitCode = 1;
  } else {
    console.log(`规范地址：${source.canonicalUrl}`);

    step("fetchMedia");
    started = Date.now();
    const media = await platforms.fetchMedia({ kind: "source", source }, workDir, signal, (p) =>
      process.stdout.write(`\r进度：${p}%`),
    );
    const audio = await stat(media.audioPath);
    console.log(`\n标题：${media.title ?? "（没有）"}`);
    console.log(`时长：${formatTimestamp(media.durationMs)}`);
    console.log(`音频：${(audio.size / 1024 / 1024).toFixed(2)} MB`);
    console.log(`封面：${media.coverPath === null ? "没有" : "有"}`);
    console.log(`耗时：${took(started)}`);
  }
} catch (error) {
  if (error instanceof JobFailure) {
    console.error(`\nJobFailure ${error.code}: ${error.detail ?? ""}`);
  } else {
    console.error(`\n${unexpected(error)}`);
  }
  process.exitCode = 1;
} finally {
  await rm(workDir, { recursive: true, force: true });
  console.log("\n临时目录已删除");
}
