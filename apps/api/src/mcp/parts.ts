import type { BilibiliParts, BilibiliPartsImport, VideoSummary } from "@verbatim/contract";
import { DomainError, type Library } from "@verbatim/core";

// What `transcribe_video` says about the other parts (分 P) of the Bilibili video it is about:
// one sentence in the answer's text, never a field of its own (DeepTutor keeps each tool's output
// format from when it connected, and refuses answers with fields it did not see then).

/**
 * Starts finding out about the parts of the video a call is about: with `all`, handing them all
 * over. `addedNow` is whether this call added the video itself, or queued it again: then the
 * hand-over found it there, but for the person it is one of the parts this call queued. Resolves
 * to the sentence to say, or null for nothing (not a Bilibili video, one part, Bilibili not
 * answering when nobody asked for the parts).
 */
export function seriesNote(
  library: Library,
  userId: string,
  video: VideoSummary,
  all: boolean,
  addedNow: boolean,
): Promise<string | null> {
  if (video.platform !== "bilibili" || video.sourceUrl === null) {
    return Promise.resolve(
      all ? "all_parts 只对 B 站分 P 视频有用，这次只处理了这一个视频。" : null,
    );
  }
  const pageUrl = video.sourceUrl;
  if (!all) {
    return library.bilibiliParts(userId, pageUrl).then(
      (listed) => partOf(listed, video),
      () => null,
    );
  }
  return library.importBilibiliParts(userId, pageUrl).then(
    (handed) => handedOver(handed, addedNow),
    (error: unknown) => {
      if (error instanceof DomainError && error.code === "unsupported_source") {
        return `其他分 P 没有提交：${error.message}`;
      }
      console.error("[mcp] handing over a Bilibili video's parts failed", error);
      return "其他分 P 这次没能提交，请稍后再用 all_parts=true 调用一次。";
    },
  );
}

/** Which part of how many this is, and how to have the rest. */
function partOf(listed: BilibiliParts, video: VideoSummary): string | null {
  if (listed.parts.length <= 1) return null;
  const part =
    listed.parts.find((p) => p.video?.id === video.id) ??
    listed.parts.find((p) => p.pageUrl === video.sourceUrl);
  if (!part) return null;
  return `这是 ${listed.parts.length} 节（分 P）里的第 ${part.p} 节；用户要整套时，用同一链接加 all_parts=true 再调用。`;
}

function handedOver(handed: BilibiliPartsImport, addedNow: boolean): string {
  const total = handed.parts.length;
  if (total <= 1) return "这个视频只有 1 节，没有其他分 P。";
  const mine = addedNow && handed.existing > 0 ? 1 : 0;
  const queued = handed.queued + mine;
  const existing = handed.existing - mine;
  const rest = total - queued - existing;
  const full =
    handed.limitReached && rest > 0
      ? `；排队已满，其余 ${rest} 节没有提交，等前面的转完再用 all_parts=true 调用一次就会接着提交`
      : "";
  return `整套共 ${total} 节（分 P）：这次排队 ${queued} 节，${existing} 节原来就在库里${full}。`;
}

/**
 * What `note` comes to within `ms`; past that, `late` (the hand-over goes on by itself). The
 * call's time is the client's: nothing about the other parts may hold its answer back for long.
 */
export async function within(
  note: Promise<string | null>,
  ms: number,
  late: string | null,
): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<string | null>((resolve) => {
    timer = setTimeout(() => resolve(late), ms);
  });
  try {
    return await Promise.race([note, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
