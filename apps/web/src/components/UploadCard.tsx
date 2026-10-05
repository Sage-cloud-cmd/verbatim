import type { CSSProperties } from "react";
import { formatBytes } from "../lib/format";
import { Icon } from "./Icon";

/** Where a local file is on its way up; shared by the library's composer and the upload-link page. */
export type UploadProgress =
  | { phase: "extracting"; name: string; percent: number }
  | { phase: "preparing"; name: string }
  | {
      phase: "uploading";
      name: string;
      loaded: number;
      total: number;
      /** Size of the video when only its sound goes up. */
      from: number | null;
    }
  | { phase: "creating"; name: string };

/**
 * The file on its way up: a ring that fills, the name and how far along, and 取消. A big video is
 * first cut down to its sound (the ring fills once for that, then again for the upload).
 */
export function UploadCard({
  state: u,
  onCancel,
}: {
  state: UploadProgress;
  onCancel: () => void;
}) {
  const percent =
    u.phase === "uploading"
      ? Math.floor((u.loaded / Math.max(1, u.total)) * 100)
      : u.phase === "extracting"
        ? u.percent
        : u.phase === "creating"
          ? 100
          : 0;
  const extracting = u.phase === "extracting";
  return (
    <div className="upload">
      <span
        className="upload-ring"
        role="progressbar"
        aria-label={extracting ? "提取声音进度" : "上传进度"}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        style={{ "--share": `${percent * 3.6}deg` } as CSSProperties}
      >
        <span>
          <Icon name={extracting ? "graphic_eq" : "upload"} />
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

function uploadStatus(u: UploadProgress, percent: number): string {
  if (u.phase === "extracting") return `正在提取声音… ${percent}%`;
  if (u.phase === "preparing") return "准备上传…";
  if (u.phase === "creating") return "正在创建任务…";
  if (u.from !== null) {
    return `只传声音 ${formatBytes(u.from)} → ${formatBytes(u.total)} · ${percent}%`;
  }
  return `${formatBytes(u.loaded)} / ${formatBytes(u.total)} · ${percent}%`;
}
