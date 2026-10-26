import { expect, test } from "bun:test";
import type { BilibiliPart, BilibiliPartsImport, VideoSummary } from "@verbatim/contract";
import {
  importOutcome,
  isBilibiliVideo,
  offerText,
  restLabel,
  seriesCategory,
  seriesOffer,
} from "./series";

const BV = "https://www.bilibili.com/video/BV1mK4y1C7Pa";

function video(id: string, state: "queued" | "ready" | "failed"): VideoSummary {
  return {
    id,
    title: `${id} #Codex做AI漫剧`,
    platform: "bilibili",
    sourceUrl: BV,
    durationMs: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    transcript:
      state === "failed"
        ? { state: "failed", error: { code: "download_failed", message: "下载失败" } }
        : state === "queued"
          ? { state: "queued", position: 1 }
          : { state: "ready" },
    notes: { state: "waiting" },
    coverUrl: null,
  } as VideoSummary;
}

/** Nine parts: 2 transcribed, 5 just added, 7 failed, the rest not in the library. */
function nine(): BilibiliPart[] {
  return Array.from({ length: 9 }, (_, i) => {
    const p = i + 1;
    const v =
      p === 2
        ? video("v2", "ready")
        : p === 5
          ? video("v5", "queued")
          : p === 7
            ? video("v7", "failed")
            : null;
    return {
      p,
      title: `第 ${p} 节 #Codex做AI漫剧`,
      durationMs: null,
      pageUrl: `${BV}?p=${p}`,
      video: v,
    };
  });
}
const series = (parts: BilibiliPart[]) => ({ title: "Codex做AI漫剧", tag: "Codex做AI漫剧", parts });

test("the rest are what is missing or failed, the part just added left out", () => {
  const offer = seriesOffer(series(nine()), { id: "v5", reused: false });
  // 1, 3, 4, 6, 8, 9 not there, 7 failed; 2 transcribed and 5 just added (queued) are not.
  expect(offer).toEqual({ total: 9, at: 5, reused: false, rest: 7 });
  expect(offer && offerText(offer)).toBe("已加入第 5 节。这个视频共 9 节");
  expect(restLabel(7)).toBe("其余 7 节也加上");
  // Submitted again when it was already there: said so, the count the same.
  const again = seriesOffer(series(nine()), { id: "v5", reused: true });
  expect(again && offerText(again)).toBe("第 5 节原来就有。这个视频共 9 节");
  // The list does not show the video that went in (read under another address): just the count.
  const unseen = seriesOffer(series(nine()), { id: "v-other", reused: false });
  expect(unseen && offerText(unseen)).toBe("这个视频共 9 节");
});

test("nothing is offered for one part, or when every part is in the library", () => {
  // A video of one part the person does not have yet (the list read it before the add landed).
  const one = nine().slice(0, 1);
  expect(seriesOffer(series(one), { id: "v5", reused: false })).toBeNull();
  const whole = nine().map((part) => ({
    ...part,
    video: part.video ?? video(`v${part.p}`, "ready"),
  }));
  whole[6] = { ...(whole[6] as BilibiliPart), video: video("v7", "ready") };
  expect(seriesOffer(series(whole), { id: "v5", reused: false })).toBeNull();
});

function imported(over: Partial<BilibiliPartsImport>): BilibiliPartsImport {
  const parts = nine().map((part) => ({
    ...part,
    video: part.video ?? video(`v${part.p}`, "queued"),
  }));
  parts[6] = { ...(parts[6] as BilibiliPart), video: video("v7", "queued") };
  return { ...series(parts), queued: 7, existing: 2, limitReached: false, ...over };
}

test("the part just added is not counted among those that were there before", () => {
  // The server counts 2 and 5 as existing; 5 is the one this person just added.
  expect(importOutcome(imported({}), { id: "v5", reused: false })).toEqual({
    text: "已加入 7 节，1 节原来就有",
    rest: null,
  });
  expect(importOutcome(imported({ existing: 1 }), { id: "v5", reused: false }).text).toBe(
    "已加入 7 节",
  );
  // It was there before this visit: it counts.
  expect(importOutcome(imported({}), { id: "v5", reused: true }).text).toBe(
    "已加入 7 节，2 节原来就有",
  );
});

test("a full queue says how far it got and keeps the button for what is left", () => {
  const parts = nine().map((part) =>
    part.p <= 4 && !part.video ? { ...part, video: video(`v${part.p}`, "queued") } : part,
  );
  // 1, 3, 4 went in; 6, 7 (failed), 8, 9 are still to add.
  const result = { ...series(parts), queued: 3, existing: 2, limitReached: true };
  expect(importOutcome(result, { id: "v5", reused: false })).toEqual({
    text: "排队满了，已加入 3 节；前面转完再点一次",
    rest: 4,
  });
});

test("the category to look at is the tag as a hashtag", () => {
  expect(seriesCategory("Codex做AI漫剧")).toBe("#Codex做AI漫剧");
  expect(seriesCategory("#Codex做AI漫剧")).toBe("#Codex做AI漫剧");
  expect(seriesCategory(null)).toBeNull();
});

test("only a Bilibili video's own page has parts to list", () => {
  expect(isBilibiliVideo({ platform: "bilibili", sourceUrl: `${BV}?p=5` })).toBe(true);
  expect(
    isBilibiliVideo({
      platform: "bilibili",
      sourceUrl: "https://www.bilibili.com/bangumi/play/ep1",
    }),
  ).toBe(false);
  expect(isBilibiliVideo({ platform: "bilibili", sourceUrl: null })).toBe(false);
});
