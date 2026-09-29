import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ExportFormat, VideoDetail } from "@verbatim/contract";
import { type FormEvent, useState } from "react";
import { api, saveFile } from "../../api/client";
import { describeError } from "../../api/errors";
import { applySummary } from "../../api/queries";
import { toast } from "../../components/toast";
import { formatDateTime, formatDuration, platformLabel } from "../../lib/format";
import { scheduleDelete } from "../library/deleteQueue";

const formats: { format: ExportFormat; label: string }[] = [
  { format: "md", label: "Markdown" },
  { format: "srt", label: "SRT" },
  { format: "vtt", label: "VTT" },
  { format: "txt", label: "TXT" },
];

function Rename({ video, onDone }: { video: VideoDetail; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState(video.title);
  const rename = useMutation({
    mutationFn: (next: string) =>
      api("patchVideo", { params: { id: video.id }, body: { title: next } }),
    onSuccess: (summary) => {
      applySummary(queryClient, summary);
      onDone();
    },
    onError: (e) =>
      toast.error(`改名失败：${describeError(e, { validation_failed: "标题需要 1 到 200 个字" })}`),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    const next = title.trim();
    if (!next || next === video.title) {
      onDone();
      return;
    }
    rename.mutate(next);
  }
  return (
    <form className="rename" onSubmit={submit}>
      <label className="sr-only" htmlFor="rename-input">
        标题
      </label>
      <input
        id="rename-input"
        // biome-ignore lint/a11y/noAutofocus: the field appears because the person asked to edit it
        autoFocus
        value={title}
        maxLength={200}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onDone();
        }}
        disabled={rename.isPending}
      />
      <button type="submit" className="primary small" disabled={rename.isPending}>
        保存
      </button>
      <button type="button" className="small" onClick={onDone} disabled={rename.isPending}>
        取消
      </button>
    </form>
  );
}

export function DetailHeader({ video }: { video: VideoDetail }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [renaming, setRenaming] = useState(false);
  const exporter = useMutation({
    mutationFn: (format: ExportFormat) =>
      api("exportVideo", { params: { id: video.id }, query: { format } }),
    onSuccess: (file, format) => saveFile(file, `${video.title}.${format}`),
    onError: (e) =>
      toast.error(`导出失败：${describeError(e, { conflict: "转录完成后才能导出" })}`),
  });
  const ready = video.transcript.state === "ready";

  return (
    <header className="detail-head">
      {renaming ? (
        <Rename video={video} onDone={() => setRenaming(false)} />
      ) : (
        <div className="title-row">
          <h1>{video.title || "（无标题）"}</h1>
          <button type="button" className="small subtle" onClick={() => setRenaming(true)}>
            改名
          </button>
        </div>
      )}
      <div className="detail-meta muted small-text">
        <span>{platformLabel[video.platform]}</span>
        {video.durationMs !== null ? <span>{formatDuration(video.durationMs)}</span> : null}
        <span>添加于 {formatDateTime(video.createdAt)}</span>
        {video.language ? <span>语言 {video.language}</span> : null}
        {video.sourceUrl ? (
          <a href={video.sourceUrl} target="_blank" rel="noopener noreferrer">
            原链接
          </a>
        ) : null}
      </div>
      <div className="detail-actions">
        <span className="muted small-text">导出</span>
        {formats.map(({ format, label }) => (
          <button
            key={format}
            type="button"
            className="small"
            disabled={!ready || exporter.isPending}
            title={ready ? `导出 ${label}` : "转录完成后才能导出"}
            onClick={() => exporter.mutate(format)}
          >
            {exporter.isPending && exporter.variables === format ? "导出中…" : label}
          </button>
        ))}
        <button
          type="button"
          className="small danger-text"
          onClick={() => {
            scheduleDelete(queryClient, video.id, video.title);
            void navigate({ to: "/" });
          }}
        >
          删除
        </button>
      </div>
    </header>
  );
}
