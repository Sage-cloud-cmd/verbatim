// Local upload in three steps: createUpload → PUT putPath (progress, cancel) → createVideo{upload}.
// Before them, big phone videos are cut down to their sound in the browser (lib/audio).

import { useQueryClient } from "@tanstack/react-query";
import type { CreateVideoResponse, Limits } from "@verbatim/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { describeError, isApiError } from "../../api/errors";
import { keys } from "../../api/queries";
import { contentTypeOf, putFile } from "../../api/upload";
import type { UploadProgress } from "../../components/UploadCard";
import { prepareUpload, SILENT_VIDEO } from "../../lib/audio/prepare";
import { formatBytes, truncate } from "../../lib/format";

export type UploadState = UploadProgress;

/** The bytes are on the server but the video could not be created yet (e.g. job limit). */
export type StalledUpload = {
  uploadId: string;
  name: string;
  title: string | undefined;
  reason: string;
};

const limitMessage = (max: number | undefined) =>
  `同时最多 ${max ?? 3} 个视频在转录，等其中一个完成后再提交`;

function titleFrom(filename: string): string | undefined {
  const title = filename
    .replace(/\.[^.]+$/, "")
    .trim()
    .slice(0, 200);
  return title || undefined;
}

export function useUpload({
  limits,
  activeJobs,
  onCreated,
}: {
  limits: Limits | undefined;
  activeJobs: number;
  onCreated: (result: CreateVideoResponse) => void;
}) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<UploadState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stalled, setStalled] = useState<StalledUpload | null>(null);
  const controller = useRef<AbortController | null>(null);
  const latest = useRef({ limits, activeJobs, onCreated });
  latest.current = { limits, activeJobs, onCreated };

  // Leaving the page cancels an upload in flight.
  useEffect(() => () => controller.current?.abort(), []);

  const createVideo = useCallback(
    async (uploadId: string, name: string, title: string | undefined) => {
      setState({ phase: "creating", name });
      try {
        const result = await api("createVideo", { body: { kind: "upload", uploadId, title } });
        setStalled(null);
        await queryClient.invalidateQueries({ queryKey: keys.videos });
        latest.current.onCreated(result);
      } catch (e) {
        const reason = describeError(e, {
          limit_reached: limitMessage(latest.current.limits?.maxActiveJobsPerUser),
        });
        if (isApiError(e, "limit_reached") || isApiError(e, "network")) {
          setStalled({ uploadId, name, title, reason });
        } else {
          setError(`上传失败：${reason}`);
        }
      }
    },
    [queryClient],
  );

  const start = useCallback(
    async (file: File) => {
      if (controller.current) return;
      setError(null);
      setStalled(null);
      const { limits: l, activeJobs: active } = latest.current;
      if (file.size === 0) {
        setError("这是一个空文件");
        return;
      }
      if (l && active >= l.maxActiveJobsPerUser) {
        setError(limitMessage(l.maxActiveJobsPerUser));
        return;
      }
      const abort = new AbortController();
      controller.current = abort;
      const name = file.name;
      setState({ phase: "preparing", name });
      try {
        // The video's sound alone when it is big; a video without sound stops here.
        const prepared = await prepareUpload(file, {
          signal: abort.signal,
          onExtracting: (percent) => setState({ phase: "extracting", name, percent }),
        });
        if (prepared.kind === "silent") {
          setError(SILENT_VIDEO);
          return;
        }
        const { file: body, from } = prepared;
        if (l && body.size > l.maxUploadBytes) {
          setError(
            `文件太大：本地文件最大 ${formatBytes(l.maxUploadBytes)}，「${truncate(name, 40)}」有 ${formatBytes(body.size)}。可以先压缩音轨，或者把视频传到 B 站后粘贴链接。`,
          );
          return;
        }
        setState({ phase: "preparing", name });
        const { uploadId, putPath } = await api(
          "createUpload",
          {
            body: {
              filename: body.name.slice(0, 255),
              sizeBytes: body.size,
              contentType: contentTypeOf(body),
            },
          },
          { signal: abort.signal },
        );
        setState({ phase: "uploading", name, loaded: 0, total: body.size, from });
        await putFile(
          putPath,
          body,
          (loaded, total) => setState({ phase: "uploading", name, loaded, total, from }),
          abort.signal,
        );
        await createVideo(uploadId, name, titleFrom(name));
      } catch (e) {
        if (abort.signal.aborted) {
          setError(null);
        } else {
          setError(
            `上传失败：${describeError(e, {
              payload_too_large: l
                ? `文件超过上传上限（${formatBytes(l.maxUploadBytes)}）`
                : "文件超过上传上限",
              unsupported_source: "只支持常见的音频和视频文件",
              validation_failed: "文件信息不符合要求（大小或格式）",
            })}`,
          );
        }
      } finally {
        controller.current = null;
        setState(null);
      }
    },
    [createVideo],
  );

  const cancel = useCallback(() => controller.current?.abort(), []);

  const retryStalled = useCallback(async () => {
    if (!stalled) return;
    setError(null);
    await createVideo(stalled.uploadId, stalled.name, stalled.title);
    setState(null);
  }, [stalled, createVideo]);

  return {
    state,
    error,
    stalled,
    start,
    cancel,
    retryStalled,
    dismissStalled: () => setStalled(null),
  };
}
