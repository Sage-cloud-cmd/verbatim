import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { CreateVideoResponse, Limits } from "@verbatim/contract";
import { type DragEvent, type FormEvent, useRef, useState } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { keys } from "../../api/queries";
import { ProgressBar } from "../../components/common";
import { showToast } from "../../components/toast";
import { formatBytes } from "../../lib/format";
import { extractUrl } from "../../lib/shareText";
import { useUpload } from "./useUpload";

export function Composer({
  limits,
  activeJobs,
}: {
  limits: Limits | undefined;
  activeJobs: number;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  function announce({ video, reused }: CreateVideoResponse) {
    const open = {
      label: "打开",
      onClick: () => void navigate({ to: "/videos/$id", params: { id: video.id } }),
    };
    const text = !reused
      ? "已加入转录队列"
      : video.transcript.state === "queued"
        ? "这个视频已在库里，上次转录失败，已重新排队"
        : "这个视频已经在库里了";
    showToast(text, { tone: reused ? "info" : "success", action: open });
  }

  const upload = useUpload({ limits, activeJobs, onCreated: announce });

  const submit = useMutation({
    mutationFn: (url: string) => api("createVideo", { body: { kind: "url", url } }),
    onSuccess: async (result) => {
      setText("");
      announce(result);
      await queryClient.invalidateQueries({ queryKey: keys.videos });
    },
    onError: (e) =>
      setError(
        describeError(e, {
          limit_reached: `同时最多 ${limits?.maxActiveJobsPerUser ?? 3} 个视频在转录，等其中一个完成后再提交`,
          unsupported_source:
            "服务器抓不了这个链接。抖音、小鹅通和 YouTube 请打开视频页面，用 Verbatim 浏览器扩展导入。",
          validation_failed: "链接格式不对",
        }),
      ),
  });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const url = extractUrl(text);
    if (!url) {
      setError("没找到链接。请粘贴视频链接，或包含链接的分享文字。");
      return;
    }
    submit.mutate(url);
  }

  function pickFile(files: FileList | null) {
    const file = files?.[0];
    if (file) void upload.start(file);
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    pickFile(event.dataTransfer.files);
  }

  const busyUploading = upload.state !== null;
  const shownError = error ?? upload.error;

  return (
    <section
      className={`composer card${dragging ? " dragging" : ""}`}
      aria-label="添加视频"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <form className="composer-row" onSubmit={onSubmit}>
        <label className="sr-only" htmlFor="composer-input">
          视频链接或分享文字
        </label>
        <input
          id="composer-input"
          type="text"
          inputMode="url"
          placeholder="粘贴视频链接或分享文字（B 站、公开音视频链接）"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
          disabled={submit.isPending}
        />
        <button type="submit" className="primary" disabled={submit.isPending || !text.trim()}>
          {submit.isPending ? "提交中…" : "转录"}
        </button>
        <button
          type="button"
          onClick={() => fileInput.current?.click()}
          disabled={busyUploading}
          title="也可以把文件拖到这里"
        >
          上传文件
        </button>
        <input
          ref={fileInput}
          type="file"
          accept="audio/*,video/*,.mkv,.opus"
          hidden
          onChange={(e) => {
            pickFile(e.target.files);
            e.target.value = "";
          }}
        />
      </form>
      <p className="muted small-text">
        抖音、小鹅通、YouTube 请用浏览器扩展在视频页面导入。
        {limits ? ` 本地文件最大 ${formatBytes(limits.maxUploadBytes)}。` : ""}
      </p>

      {upload.state ? (
        <div className="upload-status">
          <div className="upload-line">
            <span className="truncate">{upload.state.name}</span>
            <span className="muted">
              {upload.state.phase === "preparing"
                ? "准备上传…"
                : upload.state.phase === "creating"
                  ? "正在创建任务…"
                  : `${formatBytes(upload.state.loaded)} / ${formatBytes(upload.state.total)}`}
            </span>
            {upload.state.phase !== "creating" ? (
              <button type="button" className="small" onClick={upload.cancel}>
                取消
              </button>
            ) : null}
          </div>
          <ProgressBar
            label="上传进度"
            value={
              upload.state.phase === "uploading"
                ? (upload.state.loaded / Math.max(1, upload.state.total)) * 100
                : upload.state.phase === "creating"
                  ? 100
                  : 0
            }
          />
        </div>
      ) : null}

      {upload.stalled ? (
        <div className="note note-warn" role="alert">
          <span>
            「{upload.stalled.name}」已经传完，但还没能加入转录：{upload.stalled.reason}
          </span>
          <span className="actions">
            <button type="button" className="small" onClick={() => void upload.retryStalled()}>
              再试一次
            </button>
            <button type="button" className="small" onClick={upload.dismissStalled}>
              放弃
            </button>
          </span>
        </div>
      ) : null}

      {shownError ? (
        <p className="note note-error" role="alert">
          {shownError}
        </p>
      ) : null}
    </section>
  );
}
