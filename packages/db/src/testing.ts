import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SegmentInput } from "@verbatim/contract";
import {
  JobFailure,
  type Platforms,
  type RecognizedSource,
  youtubeThumbnail,
} from "@verbatim/core";

/*
 * A deterministic stand-in for packages/platforms, for tests and for running the API and worker
 * locally without provider keys (`VERBATIM_FAKE_PLATFORMS=1`). Never touches the network.
 *   - Keys containing "bad" are rejected (auth failure); models are fixed lists.
 *   - Source URLs containing "fail" fail to download; media URLs containing "expired" are expired.
 *   - A Bilibili video has one part unless a test says otherwise (`bilibiliParts` override); a
 *     bangumi link has none.
 *   - Bilibili videos have a cover at `https://i0.hdslb.com/fake/<sourceKey>.jpg`; YouTube ones at
 *     YouTube's thumbnail; cover URLs containing "fail" cannot be fetched.
 */

const MEDIA_EXT = /\.(mp3|m4a|wav|aac|ogg|flac|mp4|mov|webm|mkv)$/i;

/** A 1×1 JPEG: what the fake's covers are. */
export const FAKE_JPEG = Uint8Array.from(
  atob(
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=",
  ),
  (c) => c.charCodeAt(0),
);

export function fakeRecognize(input: string): RecognizedSource | null {
  const match = /https?:\/\/[^\s，。！？、]+/.exec(input);
  if (!match) return null;
  let url: URL;
  try {
    url = new URL(match[0]);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www|m)\./, "");
  const bv = /\/video\/(BV[0-9A-Za-z]{10})/.exec(url.pathname)?.[1];
  if (host === "bilibili.com" && bv) {
    const p = Number(url.searchParams.get("p") ?? "1") || 1;
    const canonicalUrl = `https://www.bilibili.com/video/${bv}${p > 1 ? `?p=${p}` : ""}`;
    return { platform: "bilibili", canonicalUrl, sourceKey: `bilibili:${bv.toLowerCase()}:p${p}` };
  }
  const yt =
    host === "youtube.com"
      ? url.searchParams.get("v")
      : host === "youtu.be"
        ? url.pathname.slice(1)
        : null;
  if (yt) {
    return {
      platform: "youtube",
      canonicalUrl: `https://www.youtube.com/watch?v=${yt}`,
      sourceKey: `youtube:${yt}`,
    };
  }
  const dy = host === "douyin.com" ? /^\/video\/(\d{8,32})$/.exec(url.pathname)?.[1] : undefined;
  if (dy) {
    return {
      platform: "douyin",
      canonicalUrl: `https://www.douyin.com/video/${dy}`,
      sourceKey: `douyin:${dy}`,
    };
  }
  const xe = /\/p\/course\/video\/(v_[0-9a-z]+)/i.exec(url.pathname)?.[1];
  if (host.endsWith(".h5.xet.pomoho.com") && xe) {
    return {
      platform: "xiaoe",
      canonicalUrl: url.origin + url.pathname,
      sourceKey: `xiaoe:${host}:${xe}`,
    };
  }
  const xc = /^\/upload\/videos\/\d{4}\/\d{2}\/([0-9a-f]{32}(?:_[a-z0-9]{1,8})?)\.mp4$/i.exec(
    url.pathname,
  )?.[1];
  if (host === "img.ixuecheng.cn" && xc) {
    const stem = xc.toLowerCase();
    return {
      platform: "xuecheng",
      canonicalUrl: url.origin + url.pathname.toLowerCase(),
      sourceKey: `xuecheng:${stem}`,
    };
  }
  if (MEDIA_EXT.test(url.pathname)) {
    url.hash = "";
    return { platform: "web", canonicalUrl: url.toString(), sourceKey: `web:${url.toString()}` };
  }
  return null;
}

export const FAKE_SEGMENTS: SegmentInput[] = [
  { startMs: 0, endMs: 4_000, text: "大家好，今天我们来聊一聊机器学习。" },
  { startMs: 4_000, endMs: 9_000, text: "Gradient descent is the workhorse of deep learning." },
  { startMs: 9_000, endMs: 15_000, text: "学习率太大会发散，太小又收敛得很慢。" },
  { startMs: 15_000, endMs: 21_000, text: "最后我们总结一下今天的三个要点。" },
];

function writeAudio(dir: string, name = "audio.mp3"): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, Buffer.alloc(4_096, 1));
  return path;
}

function assertKey(apiKey: string, code: "asr_auth_failed" | "llm_auth_failed"): void {
  if (apiKey.includes("bad")) throw new JobFailure(code, "provider rejected the key");
}

export function fakePlatforms(overrides: Partial<Platforms> = {}): Platforms {
  return {
    async recognize(input) {
      return fakeRecognize(input);
    },
    async downloadEphemeral(_source, mediaUrls, destDir) {
      if (mediaUrls.every((url) => url.includes("expired"))) {
        throw new JobFailure("source_unavailable", "link expired");
      }
      const path = writeAudio(destDir, "download.mp3");
      return { path, bytes: 4_096 };
    },
    async fetchMedia(input, workDir, _signal, onProgress) {
      if (input.kind === "source" && input.source.canonicalUrl.includes("fail")) {
        throw new JobFailure("download_failed", "fake download failure");
      }
      onProgress(50);
      const audioPath = writeAudio(workDir);
      onProgress(100);
      return {
        title: input.kind === "source" ? `Fake video ${input.source.sourceKey}` : null,
        durationMs: 21_000,
        audioPath,
        subtitles: null,
        coverUrl:
          input.kind === "source" && input.source.platform === "bilibili"
            ? `https://i0.hdslb.com/fake/${input.source.sourceKey}.jpg`
            : null,
        coverPath: null,
      };
    },
    async fetchCover(url, destDir) {
      if (url.includes("fail")) throw new JobFailure("download_failed", "fake cover failure");
      mkdirSync(destDir, { recursive: true });
      const path = join(destDir, "cover.jpg");
      writeFileSync(path, FAKE_JPEG);
      return path;
    },
    async findCover(video) {
      if (video.platform === "youtube") return youtubeThumbnail(video.sourceUrl);
      if (video.platform !== "bilibili" || video.sourceUrl === null) return null;
      const source = fakeRecognize(video.sourceUrl);
      return source ? `https://i0.hdslb.com/fake/${source.sourceKey}.jpg` : null;
    },
    async bilibiliParts(source) {
      if (source.platform !== "bilibili" || !source.canonicalUrl.includes("/video/")) {
        throw new JobFailure("source_unsupported", "只有 B 站普通视频有分 P");
      }
      if (source.canonicalUrl.includes("fail")) {
        throw new JobFailure("source_unavailable", "视频不存在或已被删除");
      }
      return {
        title: `Fake video ${source.sourceKey}`,
        parts: [{ p: 1, name: "", durationMs: 21_000 }],
      };
    },
    async transcribe(_audio, credentials, _signal, onProgress) {
      assertKey(credentials.apiKey, "asr_auth_failed");
      onProgress(100);
      return {
        segments: FAKE_SEGMENTS,
        language: "zh",
        engine: `${credentials.provider}/${credentials.model}`,
      };
    },
    async writeSeriesOverview(input, credentials) {
      assertKey(credentials.apiKey, "llm_auth_failed");
      const lines = input.parts.map((part) => `${part.index}. **${part.title}**：要点`).join("\n");
      return {
        markdown: `《${input.title}》的概览。\n\n## 各节要点\n\n${lines}\n`,
        model: credentials.model,
      };
    },
    async writeNotes(input, credentials, _signal, onProgress) {
      assertKey(credentials.apiKey, "llm_auth_failed");
      onProgress(100);
      const bullets = input.segments
        .map((s) => {
          const total = Math.floor(s.startMs / 1000);
          const stamp = `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
          return `- ${s.text} [${stamp}]`;
        })
        .join("\n");
      return {
        markdown: `## 概要\n\n《${input.title}》的要点如下。\n\n## 要点\n\n${bullets}\n`,
        model: credentials.model,
      };
    },
    async testProvider(_slot, credentials) {
      return credentials.apiKey.includes("bad")
        ? { ok: false, reason: "auth_failed" }
        : { ok: true, modelMissing: false };
    },
    async listModels(slot, credentials) {
      if (credentials.apiKey.includes("bad")) return { ok: false, reason: "auth_failed" };
      return slot === "llm"
        ? { ok: true, models: ["deepseek-chat", "qwen-plus"], filtered: true }
        : { ok: true, models: ["qwen-audio-3.1-asr-flash"], filtered: true };
    },
    ...overrides,
  };
}
