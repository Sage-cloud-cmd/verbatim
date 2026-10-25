// One file through an upload link: the sound of a big video (or the file itself) → createUpload →
// PUT with progress → create the video. Like the composer's useUpload, but the link is the only
// credential, the size limit comes from the link, and a failed send can be retried without picking
// (or cutting) the file again.

import type { UploadLinkInfo } from "@verbatim/contract";
import { titleFromFilename } from "@verbatim/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, type ErrorCode } from "../../api/client";
import { describeError } from "../../api/errors";
import { contentTypeOf, isUploadable, NOT_UPLOADABLE } from "../../api/upload";
import { putWithLink, type UploadLinkClient } from "../../api/uploadLink";
import type { UploadProgress } from "../../components/UploadCard";
import { prepareUpload, SILENT_VIDEO } from "../../lib/audio/prepare";
import { formatBytes, truncate } from "../../lib/format";

/** A file ready to go up again: its bytes (maybe just the sound), and the upload once it is across. */
type Pending = { name: string; body: File; from: number | null; uploadId: string | null };

export type LinkUploadStage =
  | { kind: "idle" }
  | { kind: "busy"; progress: UploadProgress }
  | { kind: "failed"; message: string; canRetry: boolean };

/** Worth trying again with the same file: the network, or the server busy or briefly broken. */
const RETRYABLE = new Set<ErrorCode>(["network", "internal", "invalid_response", "limit_reached"]);

export function useLinkUpload({
  code,
  client,
  info,
  onDone,
  onLinkChanged,
}: {
  code: string;
  client: UploadLinkClient;
  info: UploadLinkInfo;
  /** The video is made; the link is used now. */
  onDone: (info: UploadLinkInfo) => void;
  /** Something failed that may mean the link was used or expired meanwhile: look again. */
  onLinkChanged: () => Promise<UploadLinkInfo | null>;
}) {
  const [stage, setStage] = useState<LinkUploadStage>({ kind: "idle" });
  const controller = useRef<AbortController | null>(null);
  const pending = useRef<Pending | null>(null);
  const latest = useRef({ info, onDone, onLinkChanged });
  latest.current = { info, onDone, onLinkChanged };

  // Leaving the page cancels what is in flight.
  useEffect(() => () => controller.current?.abort(), []);

  const send = useCallback(
    async (item: Pending, signal: AbortSignal) => {
      const { name, body, from } = item;
      const progress = (p: UploadProgress) => setStage({ kind: "busy", progress: p });
      try {
        if (!item.uploadId) {
          progress({ phase: "preparing", name });
          const created = await client(
            "uploadLinkCreateUpload",
            {
              body: {
                filename: body.name.slice(0, 255),
                sizeBytes: body.size,
                contentType: contentTypeOf(body),
              },
            },
            { signal },
          );
          progress({ phase: "uploading", name, loaded: 0, total: body.size, from });
          await putWithLink(
            code,
            created.putPath,
            body,
            (loaded, total) => progress({ phase: "uploading", name, loaded, total, from }),
            signal,
          );
          item.uploadId = created.uploadId;
        }
        progress({ phase: "creating", name });
        const title = latest.current.info.title ? undefined : titleFromFilename(name);
        const done = await client(
          "uploadLinkCreateVideo",
          { body: { uploadId: item.uploadId, title } },
          { signal },
        );
        pending.current = null;
        setStage({ kind: "idle" });
        latest.current.onDone(done);
      } catch (e) {
        if (signal.aborted) {
          pending.current = null;
          setStage({ kind: "idle" });
          return;
        }
        const failure: ErrorCode = e instanceof ApiError ? e.code : "internal";
        const retry = RETRYABLE.has(failure);
        if (failure !== "network") {
          // Used or expired meanwhile (another tab, a second phone)? Then that is the answer.
          const now = await latest.current.onLinkChanged().catch(() => null);
          if (now && now.state !== "open") {
            pending.current = null;
            setStage({ kind: "idle" });
            return;
          }
        }
        pending.current = retry ? item : null;
        setStage({
          kind: "failed",
          canRetry: retry,
          message: `没传上去：${describeError(e, {
            network: "网络断了。连上网后点「重试」，不用重新选文件",
            restarting: "服务器正在重启。过几秒点「重试」，不用重新选文件",
            payload_too_large: "文件超过上传上限",
            unsupported_source: "只支持常见的音频和视频文件",
            validation_failed: "文件信息不符合要求（大小或格式）",
          })}`,
        });
      }
    },
    [client, code],
  );

  const start = useCallback(
    async (file: File) => {
      if (controller.current) return;
      if (file.size === 0) {
        setStage({ kind: "failed", message: "这是一个空文件，换一个试试", canRetry: false });
        return;
      }
      if (!isUploadable(file)) {
        setStage({ kind: "failed", message: NOT_UPLOADABLE, canRetry: false });
        return;
      }
      const abort = new AbortController();
      controller.current = abort;
      const name = file.name;
      setStage({ kind: "busy", progress: { phase: "preparing", name } });
      try {
        const prepared = await prepareUpload(file, {
          signal: abort.signal,
          onExtracting: (percent) =>
            setStage({ kind: "busy", progress: { phase: "extracting", name, percent } }),
        });
        if (prepared.kind === "silent") {
          setStage({ kind: "failed", message: SILENT_VIDEO, canRetry: false });
          return;
        }
        const max = latest.current.info.maxUploadBytes;
        if (prepared.file.size > max) {
          setStage({
            kind: "failed",
            canRetry: false,
            message: `文件太大：最大 ${formatBytes(max)}，「${truncate(name, 30)}」${
              prepared.from === null ? "有" : "只留声音也有"
            } ${formatBytes(prepared.file.size)}。`,
          });
          return;
        }
        const item = { name, body: prepared.file, from: prepared.from, uploadId: null };
        pending.current = item;
        await send(item, abort.signal);
      } catch {
        // Only a cancel gets here: prepareUpload keeps the original file on anything else.
        setStage({ kind: "idle" });
      } finally {
        controller.current = null;
      }
    },
    [send],
  );

  const retry = useCallback(async () => {
    const item = pending.current;
    if (!item || controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    try {
      await send(item, abort.signal);
    } finally {
      controller.current = null;
    }
  }, [send]);

  const cancel = useCallback(() => controller.current?.abort(), []);
  return { stage, start, retry, cancel };
}
