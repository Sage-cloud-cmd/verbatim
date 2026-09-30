import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ExportFormat, VideoDetail } from "@verbatim/contract";
import { type FormEvent, useId, useRef, useState } from "react";
import { api, saveFile } from "../../api/client";
import { describeError } from "../../api/errors";
import { applySummary } from "../../api/queries";
import { Icon } from "../../components/Icon";
import { Menu, MenuItem } from "../../components/Menu";
import { TopBarActions, TopBarBack, TopBarMenu } from "../../components/TopBar";
import { showToast, toast } from "../../components/toast";
import { formatDateTime, formatDuration, platformLabel } from "../../lib/format";
import { scheduleDelete } from "../library/deleteQueue";

const formats: { format: ExportFormat; label: string }[] = [
  { format: "md", label: "Markdown（笔记 + 转录）" },
  { format: "srt", label: "SRT 字幕" },
  { format: "vtt", label: "VTT 字幕" },
  { format: "txt", label: "TXT 纯文本" },
];

/** Back, export and delete in the top bar; on phones export and delete fold into "more". */
export function DetailBar({ video }: { video: VideoDetail }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const exportRef = useRef<HTMLButtonElement>(null);
  const exportMenu = useId();
  const exporter = useMutation({
    mutationFn: (format: ExportFormat) =>
      api("exportVideo", { params: { id: video.id }, query: { format } }),
    onSuccess: (file, format) => {
      saveFile(file, `${video.title}.${format}`);
      showToast("已开始下载", { icon: "download" });
    },
    onError: (e) =>
      toast.error(`导出失败：${describeError(e, { conflict: "转录完成后才能导出" })}`),
  });
  const ready = video.transcript.state === "ready";

  function remove() {
    scheduleDelete(queryClient, video.id, video.title);
    void navigate({ to: "/" });
  }

  const exportItems = (
    <>
      <span className="menu-label">{ready ? "导出为" : "转录完成后才能导出"}</span>
      {formats.map(({ format, label }) => (
        <MenuItem
          key={format}
          disabled={!ready || exporter.isPending}
          onSelect={() => exporter.mutate(format)}
        >
          {label}
        </MenuItem>
      ))}
    </>
  );

  return (
    <>
      <TopBarBack to="/" label="返回视频库" />
      <TopBarActions>
        <button
          ref={exportRef}
          type="button"
          className="tb-export"
          popoverTarget={exportMenu}
          disabled={exporter.isPending}
        >
          <Icon name="ios_share" />
          {exporter.isPending ? "导出中…" : "导出"}
          <Icon name="expand_more" className="tb-export-caret" />
        </button>
        <Menu id={exportMenu} anchor={exportRef} className="menu-wide">
          {exportItems}
        </Menu>
        <button
          type="button"
          className="icon-btn danger tb-delete"
          aria-label="删除视频"
          title="删除"
          onClick={remove}
        >
          <Icon name="delete" />
        </button>
      </TopBarActions>
      <TopBarMenu>
        {exportItems}
        <span className="menu-sep" />
        <MenuItem icon="delete" danger onSelect={remove}>
          删除视频
        </MenuItem>
      </TopBarMenu>
    </>
  );
}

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
      <div className="rename-actions">
        <button type="submit" className="btn btn-primary" disabled={rename.isPending}>
          {rename.isPending ? "保存中…" : "保存"}
        </button>
        <button type="button" className="btn btn-gray" onClick={onDone} disabled={rename.isPending}>
          取消
        </button>
      </div>
    </form>
  );
}

/** Platform, length, dates and the title (renamable). */
export function VideoHeading({ video }: { video: VideoDetail }) {
  const [renaming, setRenaming] = useState(false);
  return (
    <div className="heading">
      <div className="heading-meta">
        <span>{platformLabel[video.platform]}</span>
        {video.durationMs !== null ? (
          <span className="tabular">{formatDuration(video.durationMs)}</span>
        ) : null}
        <span>
          <span className="only-wide">添加于 </span>
          {formatDateTime(video.createdAt)}
        </span>
        {video.language ? <span>语言 {video.language}</span> : null}
        {video.sourceUrl ? (
          <a href={video.sourceUrl} target="_blank" rel="noopener noreferrer">
            原链接 ↗
          </a>
        ) : null}
      </div>
      {renaming ? (
        <Rename video={video} onDone={() => setRenaming(false)} />
      ) : (
        <h1 className="heading-title">
          {video.title || "（无标题）"}
          <button
            type="button"
            className="heading-rename"
            aria-label="改名"
            title="改名"
            onClick={() => setRenaming(true)}
          >
            <Icon name="edit" />
          </button>
        </h1>
      )}
    </div>
  );
}
