// A local upload in three steps: createUpload → PUT putPath (progress, cancel) → createVideo.
// Before them, big phone videos are cut down to their sound in the browser (lib/audio).
// The upload belongs to the tab, not to the page showing it: it keeps going while the person
// looks at another page, the browser asks before the tab is closed over it, and a file that did
// not go up (the network dropped, the server was busy) is held so it can be sent again as it is.
import type { QueryClient } from "@tanstack/react-query";
import type { CreateVideoResponse, Limits } from "@verbatim/contract";
import { titleFromFilename } from "@verbatim/core";
import { useSyncExternalStore } from "react";
import { ApiError, api, type ErrorCode } from "../../api/client";
import { describeError } from "../../api/errors";
import { addVideo } from "../../api/lists";
import { applySummary } from "../../api/queries";
import {
  contentTypeOf,
  isUploadable,
  NOT_UPLOADABLE,
  putFile,
  RETRYABLE_UPLOAD,
} from "../../api/upload";
import { toast } from "../../components/toast";
import type { UploadProgress } from "../../components/UploadCard";
import { prepareUpload, SILENT_VIDEO } from "../../lib/audio/prepare";
import { formatBytes, truncate } from "../../lib/format";

export type UploadsState = {
  /** The file on its way up. */
  progress: UploadProgress | null;
  /** Why the last file did not go up, when sending the same file again would not help. */
  error: string | null;
  /**
   * A file that can be sent again as it is. `sent`: its bytes are on the server already and only
   * the video is still to be made.
   */
  held: { name: string; reason: string; sent: boolean } | null;
};

/** What a run needs from the page that starts it. */
export type UploadContext = {
  client: QueryClient;
  limits: Limits | undefined;
  /** How many of the person's videos are being transcribed now, as far as the page knows. */
  activeJobs: number;
  onCreated: (result: CreateVideoResponse) => void;
};

/** The bytes to send (maybe just the sound), and the upload once they are across. */
type Held = { name: string; body: File; from: number | null; uploadId: string | null };

let state: UploadsState = { progress: null, error: null, held: null };
let controller: AbortController | null = null;
let held: Held | null = null;
const listeners = new Set<() => void>();

// Closing the tab mid-upload loses it: the browser asks first.
const warn = (event: BeforeUnloadEvent) => event.preventDefault();

function set(patch: Partial<UploadsState>) {
  const wasBusy = state.progress !== null;
  state = { ...state, ...patch };
  const busy = state.progress !== null;
  if (busy !== wasBusy && typeof window !== "undefined") {
    if (busy) window.addEventListener("beforeunload", warn);
    else window.removeEventListener("beforeunload", warn);
  }
  for (const listener of listeners) listener();
}

const limitMessage = (max: number | undefined) =>
  `排队和转录中的视频最多 ${max ?? 60} 个，请等前面的转完再提交`;

async function send(item: Held, context: UploadContext, signal: AbortSignal) {
  const { name, body, from } = item;
  try {
    if (!item.uploadId) {
      set({ progress: { phase: "preparing", name } });
      const { uploadId, putPath } = await api(
        "createUpload",
        {
          body: {
            filename: body.name.slice(0, 255),
            sizeBytes: body.size,
            contentType: contentTypeOf(body),
          },
        },
        { signal },
      );
      set({ progress: { phase: "uploading", name, loaded: 0, total: body.size, from } });
      await putFile(
        putPath,
        body,
        (loaded, total) => set({ progress: { phase: "uploading", name, loaded, total, from } }),
        signal,
      );
      item.uploadId = uploadId;
    }
    set({ progress: { phase: "creating", name } });
    const result = await api("createVideo", {
      body: {
        kind: "upload",
        uploadId: item.uploadId,
        title: titleFromFilename(name) || undefined,
      },
    });
    held = null;
    set({ progress: null, held: null });
    // Its card is in the lists with the answer; they catch up behind it.
    if (result.reused) applySummary(context.client, result.video);
    else addVideo(context.client, result.video);
    context.onCreated(result);
  } catch (e) {
    if (signal.aborted) {
      held = null;
      set({ progress: null, error: null, held: null });
      return;
    }
    const max = context.limits?.maxActiveJobsPerUser;
    const maxUpload = context.limits?.maxUploadBytes;
    const code: ErrorCode = e instanceof ApiError ? e.code : "internal";
    const reason = describeError(e, {
      limit_reached: limitMessage(max),
      network: "网络断了。连上网后点「重试」，不用重新选文件",
      restarting: "服务器正在重启。过几秒点「重试」，不用重新选文件",
      payload_too_large: maxUpload
        ? `文件超过上传上限（${formatBytes(maxUpload)}）`
        : "文件超过上传上限",
      unsupported_source: "只支持常见的音频和视频文件",
      validation_failed: "文件信息不符合要求（大小或格式）",
    });
    if (RETRYABLE_UPLOAD.has(code)) {
      held = item;
      set({ progress: null, held: { name, reason, sent: item.uploadId !== null } });
    } else {
      held = null;
      set({ progress: null, held: null, error: `上传失败：${reason}` });
    }
    // Nobody is looking at the composer (another page is open): say so where they are.
    if (listeners.size === 0) toast.error(`「${truncate(name, 24)}」没传上去，回到视频库可以重试`);
  }
}

/** Sends `file`; does nothing while another is on its way. */
export async function startUpload(file: File, context: UploadContext): Promise<void> {
  if (controller) return;
  held = null;
  set({ error: null, held: null });
  const { limits, activeJobs } = context;
  if (file.size === 0) {
    set({ error: "这是一个空文件" });
    return;
  }
  if (!isUploadable(file)) {
    set({ error: `「${truncate(file.name, 40)}」${NOT_UPLOADABLE}` });
    return;
  }
  if (limits && activeJobs >= limits.maxActiveJobsPerUser) {
    set({ error: limitMessage(limits.maxActiveJobsPerUser) });
    return;
  }
  const abort = new AbortController();
  controller = abort;
  const name = file.name;
  set({ progress: { phase: "preparing", name } });
  try {
    // The video's sound alone when it is big; a video without sound stops here.
    const prepared = await prepareUpload(file, {
      signal: abort.signal,
      onExtracting: (percent) => set({ progress: { phase: "extracting", name, percent } }),
    }).catch(() => null);
    // Only a cancel fails here: prepareUpload keeps the original file on anything else.
    if (prepared === null) {
      set({ progress: null, error: null });
      return;
    }
    if (prepared.kind === "silent") {
      set({ progress: null, error: SILENT_VIDEO });
      return;
    }
    const { file: body, from } = prepared;
    if (limits && body.size > limits.maxUploadBytes) {
      set({
        progress: null,
        error: `文件太大：本地文件最大 ${formatBytes(limits.maxUploadBytes)}，「${truncate(name, 40)}」有 ${formatBytes(body.size)}。可以先压缩音轨，或者把视频传到 B 站后粘贴链接。`,
      });
      return;
    }
    await send({ name, body, from, uploadId: null }, context, abort.signal);
  } finally {
    controller = null;
  }
}

/** Sends the held file again: from the start, or only the last step when its bytes are across. */
export async function retryUpload(context: UploadContext): Promise<void> {
  const item = held;
  if (!item || controller) return;
  const abort = new AbortController();
  controller = abort;
  set({ error: null, held: null });
  try {
    await send(item, context, abort.signal);
  } finally {
    controller = null;
  }
}

export function cancelUpload(): void {
  controller?.abort();
}

/** Lets go of the held file and the last error. */
export function dismissUpload(): void {
  held = null;
  set({ error: null, held: null });
}

/**
 * Lets go of the last error, the line under the link box, and nothing else: a file held for
 * another try stays. For when the person has moved on (typed a link, sent one, left the page).
 */
export function clearUploadError(): void {
  if (state.error !== null) set({ error: null });
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The upload as it stands now. */
export const uploadsNow = (): UploadsState => state;

export function useUploads(): UploadsState {
  return useSyncExternalStore(subscribe, uploadsNow);
}
