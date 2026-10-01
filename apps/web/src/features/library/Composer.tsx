import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { CreateVideoResponse, Limits } from "@verbatim/contract";
import { type DragEvent, type FormEvent, useRef, useState } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { keys } from "../../api/queries";
import { ProgressBar } from "../../components/common";
import { Icon } from "../../components/Icon";
import { showToast } from "../../components/toast";
import { formatBytes, truncate } from "../../lib/format";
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
  const maxUpload = limits ? formatBytes(limits.maxUploadBytes) : null;
  const u = upload.state;

  return (
    <section
      className="composer"
      data-dragging={dragging}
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
        <div className="composer-field" data-filled={text !== ""} data-invalid={error !== null}>
          <Icon name="link" />
          <label className="sr-only" htmlFor="composer-input">
            视频链接或分享文字
          </label>
          <input
            id="composer-input"
            type="text"
            inputMode="url"
            autoComplete="off"
            placeholder="粘贴视频链接或分享文字（B 站、公开音视频链接）"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
            }}
            disabled={submit.isPending}
          />
        </div>
        <button type="submit" className="composer-go" disabled={submit.isPending || !text.trim()}>
          {submit.isPending ? "提交中…" : "转录"}
        </button>
        <button
          type="button"
          className="composer-upload"
          data-invalid={upload.error !== null}
          onClick={() => fileInput.current?.click()}
          disabled={busyUploading}
          title="也可以把文件拖到这里"
        >
          <Icon name="upload" />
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
      <p className="composer-hint">
        <span className="only-wide">
          抖音、小鹅通、YouTube 请用浏览器扩展在视频页面导入。
          {maxUpload ? `本地文件最大 ${maxUpload}，也可以直接拖进这里。` : null}
        </span>
        <span className="only-narrow">
          抖音、小鹅通、YouTube 请用浏览器扩展导入。
          {maxUpload ? `本地文件最大 ${maxUpload}。` : null}
        </span>
      </p>

      {(error ?? upload.error) ? (
        <p className="note note-error" role="alert">
          <Icon name="error" />
          <span className="note-text">{error ?? upload.error}</span>
        </p>
      ) : null}

      {u ? (
        <div className="upload">
          <div className="upload-line">
            <Icon name="audio_file" className="only-wide" />
            <span className="upload-name" title={u.name}>
              {u.name}
            </span>
            <span className="upload-status only-wide">{uploadStatus(u)}</span>
            {u.phase !== "creating" ? (
              <button type="button" className="upload-cancel" onClick={upload.cancel}>
                取消
              </button>
            ) : null}
          </div>
          <ProgressBar
            label="上传进度"
            value={
              u.phase === "uploading"
                ? (u.loaded / Math.max(1, u.total)) * 100
                : u.phase === "creating"
                  ? 100
                  : 0
            }
          />
          <span className="upload-status only-narrow">{uploadStatus(u)}</span>
        </div>
      ) : null}

      {upload.stalled ? (
        <div className="note note-warn" role="alert">
          <Icon name="warning" />
          <span className="note-text">
            「{truncate(upload.stalled.name, 40)}」已经传完，但还没能加入转录：
            {upload.stalled.reason}
          </span>
          <button
            type="button"
            className="btn btn-card btn-sm"
            onClick={() => void upload.retryStalled()}
          >
            再试一次
          </button>
          <button type="button" className="btn btn-card btn-sm" onClick={upload.dismissStalled}>
            放弃
          </button>
        </div>
      ) : null}
    </section>
  );
}

function uploadStatus(u: NonNullable<ReturnType<typeof useUpload>["state"]>): string {
  if (u.phase === "preparing") return "准备上传…";
  if (u.phase === "creating") return "正在创建任务…";
  return `${formatBytes(u.loaded)} / ${formatBytes(u.total)}`;
}
