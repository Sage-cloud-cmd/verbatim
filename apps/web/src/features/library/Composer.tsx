import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { CreateVideoResponse, Limits } from "@verbatim/contract";
import {
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { keys } from "../../api/queries";
import { Icon } from "../../components/Icon";
import { showToast } from "../../components/toast";
import { formatBytes, truncate } from "../../lib/format";
import { extractUrl } from "../../lib/shareText";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { useUpload } from "./useUpload";

/** 「浏览器扩展」 in a hint or an error becomes a link to the page that installs it. */
function linkExtension(text: string): ReactNode {
  const at = text.indexOf("浏览器扩展");
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <Link to="/connect/extension">浏览器扩展</Link>
      {text.slice(at + "浏览器扩展".length)}
    </>
  );
}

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
  const pick = useRef(pickFile);
  pick.current = pickFile;

  // A file can be dropped anywhere on the page, which also keeps the browser from opening it.
  useEffect(() => {
    let depth = 0;
    const carriesFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
    const enter = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      depth += 1;
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const over = (e: DragEvent) => {
      if (carriesFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      pick.current(e.dataTransfer?.files ?? null);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);

  const phone = useMediaQuery("(max-width: 719px)");
  const busyUploading = upload.state !== null;
  const maxUpload = limits ? formatBytes(limits.maxUploadBytes) : null;
  const u = upload.state;
  const ready = text.trim() !== "";

  return (
    <section className="composer" aria-label="添加视频">
      <form className="composer-row" onSubmit={onSubmit}>
        <div
          className="composer-field"
          data-filled={text !== ""}
          data-invalid={error !== null}
          data-dragging={dragging}
        >
          <Icon name="link" />
          <label className="sr-only" htmlFor="composer-input">
            视频链接或分享文字
          </label>
          <input
            id="composer-input"
            type="text"
            inputMode="url"
            autoComplete="off"
            placeholder={
              phone ? "粘贴视频链接或分享文字" : "粘贴视频链接或分享文字（B 站、公开音视频链接）"
            }
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
            }}
            disabled={submit.isPending}
          />
          <button
            type="submit"
            className="composer-go"
            data-ready={ready}
            disabled={submit.isPending || !ready}
          >
            {submit.isPending ? "提交中…" : "转录"}
          </button>
        </div>
        <button
          type="button"
          className="composer-upload"
          data-invalid={upload.error !== null}
          data-dragging={dragging}
          onClick={() => fileInput.current?.click()}
          disabled={busyUploading}
          aria-label="上传文件"
          title="上传文件（也可以拖进页面）"
        >
          <Icon name="upload" />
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
        抖音、小鹅通、YouTube 请用<Link to="/connect/extension">浏览器扩展</Link>导入。
        {maxUpload
          ? phone
            ? `本地文件最大 ${maxUpload}。`
            : `本地文件最大 ${maxUpload}，也可以直接拖进页面。`
          : null}
      </p>

      {(error ?? upload.error) ? (
        <p className="note note-error" role="alert">
          <Icon name="error" />
          <span className="note-text">{linkExtension(error ?? upload.error ?? "")}</span>
        </p>
      ) : null}

      {u ? <UploadCard state={u} onCancel={upload.cancel} /> : null}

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

type Upload = NonNullable<ReturnType<typeof useUpload>["state"]>;

/** The file on its way up: a ring that fills, the name and how much is across, and 取消. */
function UploadCard({ state: u, onCancel }: { state: Upload; onCancel: () => void }) {
  const percent =
    u.phase === "uploading"
      ? Math.floor((u.loaded / Math.max(1, u.total)) * 100)
      : u.phase === "creating"
        ? 100
        : 0;
  return (
    <div className="upload">
      <span
        className="upload-ring"
        role="progressbar"
        aria-label="上传进度"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        style={{ "--share": `${percent * 3.6}deg` } as CSSProperties}
      >
        <span>
          <Icon name="upload" />
        </span>
      </span>
      <span className="upload-info">
        <span className="upload-name" title={u.name}>
          {u.name}
        </span>
        <span className="upload-status">{uploadStatus(u, percent)}</span>
      </span>
      {u.phase !== "creating" ? (
        <button type="button" className="upload-cancel" onClick={onCancel}>
          取消
        </button>
      ) : null}
    </div>
  );
}

function uploadStatus(u: Upload, percent: number): string {
  if (u.phase === "preparing") return "准备上传…";
  if (u.phase === "creating") return "正在创建任务…";
  return `${formatBytes(u.loaded)} / ${formatBytes(u.total)} · ${percent}%`;
}
