import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import type { ExportFormat, VideoDetail } from "@verbatim/contract";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import { api, saveFile } from "../../api/client";
import { describeError } from "../../api/errors";
import { applySummary } from "../../api/queries";
import { TitleTags } from "../../components/common";
import { ConfirmDialog } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Menu, MenuItem } from "../../components/Menu";
import {
  goBack,
  TopBarActions,
  TopBarBack,
  TopBarMenu,
  useLeaveForLibrary,
} from "../../components/TopBar";
import { showToast, toast } from "../../components/toast";
import {
  exportFilename,
  formatDateTime,
  formatDuration,
  platformLabel,
  splitHashtags,
  titleSize,
} from "../../lib/format";
import { useClamped } from "../../lib/useClamped";
import { scheduleDelete } from "../library/deleteQueue";
import { backFrom } from "../library/returnTo";
import { SeriesTrail } from "../series/SeriesNav";
import { titleEdit } from "../series/view";
import { hasUnsavedNotes } from "./Notes";

/** The formats a transcript is exported in, as the menus list them. */
export const exportFormats: { format: ExportFormat; label: string }[] = [
  { format: "md", label: "Markdown（笔记 + 转录）" },
  { format: "srt", label: "SRT 字幕" },
  { format: "vtt", label: "VTT 字幕" },
  { format: "txt", label: "TXT 纯文本" },
];

const languageNames: Record<string, string> = {
  zh: "中文",
  en: "英文",
  ja: "日文",
  ko: "韩文",
  yue: "粤语",
  es: "西班牙文",
  fr: "法文",
  de: "德文",
  ru: "俄文",
};

/** A transcript language as a person says it; a language not listed shows as its code. */
function languageName(code: string): string {
  const main = code.trim().toLowerCase().split(/[-_]/)[0] ?? "";
  return languageNames[main] ?? code.toUpperCase();
}

/** Back, export and delete in the top bar; on phones export and delete fold into "more". */
export function DetailBar({ video }: { video: VideoDetail }) {
  const queryClient = useQueryClient();
  const leave = useLeaveForLibrary();
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const exportRef = useRef<HTMLButtonElement>(null);
  const exportMenu = useId();
  const exporter = useMutation({
    mutationFn: (format: ExportFormat) =>
      api("exportVideo", { params: { id: video.id }, query: { format } }),
    onSuccess: (file, format) => {
      saveFile(file, exportFilename(video.title, format));
      showToast("已开始下载", { icon: "download" });
    },
    onError: (e) =>
      toast.error(`导出失败：${describeError(e, { conflict: "转录完成后才能导出" })}`),
  });
  const ready = video.transcript.state === "ready";

  // Back where the person came from, as the arrow would: the library keeps its place.
  function remove() {
    scheduleDelete(queryClient, video.id, video.title);
    leave();
  }
  // A notes edit that is not saved goes with the video, so that is asked first.
  function askThenRemove() {
    if (hasUnsavedNotes(queryClient, video.id)) setAsking(true);
    else remove();
  }
  // Once the question is answered, the notes must not ask their own "leave without saving?" on
  // the way out: the same way back as `leave`, past that blocker.
  function removeAfterAsking() {
    setAsking(false);
    scheduleDelete(queryClient, video.id, video.title);
    goBack(router, backFrom(router.state.location.state.__TSR_index), { ignoreBlocker: true });
  }

  const exportItems = (
    <>
      <span className="menu-label">{ready ? "导出为" : "转录完成后才能导出"}</span>
      {exportFormats.map(({ format, label }) => (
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
      <TopBarBack
        label={video.series ? "返回合集" : "返回视频库"}
        series={video.series?.id ?? null}
      />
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
          onClick={askThenRemove}
        >
          <Icon name="delete" />
        </button>
      </TopBarActions>
      <TopBarMenu>
        {exportItems}
        <span className="menu-sep" />
        <MenuItem icon="delete" danger onSelect={askThenRemove}>
          删除视频
        </MenuItem>
      </TopBarMenu>
      <ConfirmDialog
        open={asking}
        title="删除这个视频？"
        body="笔记里没保存的修改会一起丢掉。"
        confirmLabel="删除"
        icon="delete"
        onConfirm={removeAfterAsking}
        onClose={() => setAsking(false)}
      />
    </>
  );
}

function Rename({ video, onDone }: { video: VideoDetail; onDone: () => void }) {
  const queryClient = useQueryClient();
  // A part of a series is renamed without its hashtags, which go back on when it is saved.
  const { initial, suffix } = titleEdit(video);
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
  return (
    <TitleField
      initial={initial}
      maxLength={200 - suffix.length}
      pending={rename.isPending}
      onCancel={onDone}
      onSave={(next) => {
        if (!next || next === initial) onDone();
        else rename.mutate(`${next}${suffix}`);
      }}
    />
  );
}

/**
 * A title being renamed in place: a textarea, so a long title can be read whole, where Enter
 * saves (not the Enter that picks a candidate of a Chinese input method) and Esc cancels.
 * `onSave` gets the text trimmed, possibly empty.
 */
export function TitleField({
  initial,
  maxLength,
  pending,
  placeholder,
  onSave,
  onCancel,
}: {
  initial: string;
  maxLength: number;
  pending: boolean;
  placeholder?: string;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(initial);
  const fieldId = useId();
  function submit(event: FormEvent) {
    event.preventDefault();
    onSave(title.trim());
  }
  return (
    <form className="rename" onSubmit={submit}>
      <label className="sr-only" htmlFor={fieldId}>
        标题
      </label>
      <textarea
        id={fieldId}
        // biome-ignore lint/a11y/noAutofocus: the field appears because the person asked to edit it
        autoFocus
        rows={2}
        value={title}
        maxLength={maxLength}
        placeholder={placeholder}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setTitle(e.target.value.replace(/\s*[\r\n]+\s*/g, " "))}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
          // Enter that picks a candidate of a Chinese input method is not "save": Chrome marks
          // it `isComposing`, Safari ends the composition first and reports keyCode 229 instead.
          if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
        disabled={pending}
      />
      <div className="rename-actions">
        <button type="submit" className="btn btn-primary" disabled={pending}>
          {pending ? "保存中…" : "保存"}
        </button>
        <button type="button" className="btn btn-gray" onClick={onCancel} disabled={pending}>
          取消
        </button>
      </div>
    </form>
  );
}

/**
 * Wraps cut-off heading text in a button that shows all of it. Text that fits stays plain, so it
 * reads as a heading rather than a control.
 */
function Expandable({
  cut,
  open,
  onToggle,
  className,
  children,
}: {
  cut: boolean;
  open: boolean;
  onToggle: () => void;
  className: string;
  children: ReactNode;
}) {
  if (!cut && !open) return children;
  return (
    <button
      type="button"
      className={className}
      aria-expanded={open}
      title={open ? "收起" : "展开完整标题"}
      onClick={onToggle}
    >
      {children}
    </button>
  );
}

/**
 * Platform, length, dates and the title (renamable). The title shows at most three lines and its
 * hashtags one quiet line below it; when either is cut off, a tap on it shows both in full.
 */
export function VideoHeading({ video }: { video: VideoDetail }) {
  const [renaming, setRenaming] = useState(false);
  const [open, setOpen] = useState(false);
  const [titleEl, setTitleEl] = useState<HTMLElement | null>(null);
  const [tagsEl, setTagsEl] = useState<HTMLElement | null>(null);
  const split = splitHashtags(video.title);
  const text = split.text;
  // A part of a series is named without its hashtags (its series' tag among them).
  const tags = video.series ? [] : split.tags;
  const tagLine = tags.join(" ");
  const titleCut = useClamped(titleEl, open, text);
  const tagsCut = useClamped(tagsEl, open, tagLine);
  const toggle = () => setOpen((o) => !o);
  return (
    <div className="heading">
      {video.series ? <SeriesTrail series={video.series} /> : null}
      <div className="heading-meta">
        <span>{platformLabel[video.platform]}</span>
        {video.durationMs !== null ? (
          <span className="tabular">{formatDuration(video.durationMs)}</span>
        ) : null}
        <span>
          <span className="only-wide">添加于 </span>
          {formatDateTime(video.createdAt)}
        </span>
        {video.language ? <span>语言 {languageName(video.language)}</span> : null}
        {video.sourceUrl ? (
          <a
            href={video.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            title={video.sourceUrl}
          >
            原链接 ↗
          </a>
        ) : null}
      </div>
      {renaming ? (
        <Rename video={video} onDone={() => setRenaming(false)} />
      ) : (
        <h1 className="heading-title" data-size={titleSize(text)}>
          <Expandable
            cut={titleCut || tagsCut}
            open={open}
            onToggle={toggle}
            className="heading-more"
          >
            <span ref={setTitleEl} className="heading-text" data-open={open}>
              {text || "（无标题）"}
            </span>
          </Expandable>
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
      {tags.length > 0 && !renaming ? (
        <Expandable
          cut={titleCut || tagsCut}
          open={open}
          onToggle={toggle}
          className="heading-tags-more"
        >
          <span ref={setTagsEl} className="heading-tags" data-open={open} title={tagLine}>
            <TitleTags tags={tags} />
          </span>
        </Expandable>
      ) : null}
    </div>
  );
}
