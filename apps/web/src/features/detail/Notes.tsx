import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useBlocker } from "@tanstack/react-router";
import type { Notes as NotesData, VideoDetail } from "@verbatim/contract";
import { Component, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../../api/client";
import { describeError, describeJobError, isApiError, isSettingsProblem } from "../../api/errors";
import { applySummary, keys, notesQuery } from "../../api/queries";
import { ErrorNote, Loading, LongText, ProgressBar } from "../../components/common";
import { ConfirmDialog, Dialog } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { showToast, toast } from "../../components/toast";
import { formatRelative, notesWritingLabel, tidyDraftTail } from "../../lib/format";
import { useReveal } from "../../lib/useReveal";
import { Markdown } from "./Markdown";
import { Thinking } from "./Thinking";

type Draft = { text: string; baseRevision: number };

// An edit that is not saved yet is also kept in this tab's storage, so that a reload, a tab the
// phone threw out, or having to sign in again does not lose it. It goes when it is saved or given
// up; closing the tab ends it.
const keptKey = (videoId: string) => `verbatim:notes-draft:${videoId}`;

function readKept(videoId: string): Draft | null {
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(keptKey(videoId)) ?? "null");
    if (typeof kept !== "object" || kept === null) return null;
    const { text, baseRevision } = kept as Record<string, unknown>;
    return typeof text === "string" && typeof baseRevision === "number"
      ? { text, baseRevision }
      : null;
  } catch {
    return null;
  }
}

/**
 * Whether this tab holds an edit of the video's notes that is not saved: what leaving the video
 * (or deleting it) would lose. It is the edit kept above, unless it has become the saved notes.
 */
export function hasUnsavedNotes(queryClient: QueryClient, videoId: string): boolean {
  const kept = readKept(videoId);
  if (!kept) return false;
  return kept.text !== queryClient.getQueryData<NotesData | null>(keys.notes(videoId))?.markdown;
}

function keep(videoId: string, draft: Draft | null): void {
  try {
    if (draft) sessionStorage.setItem(keptKey(videoId), JSON.stringify(draft));
    else sessionStorage.removeItem(keptKey(videoId));
  } catch {
    // Storage is closed or full: the edit lives in the page only.
  }
}

/** What the notes area remembers of a notes job from one poll to the next. */
type Run = {
  state: VideoDetail["notes"]["state"];
  /** The draft as last polled; null outside `generating`. */
  draft: string | null;
  /** The transcript the draft on screen is written from; outside a job, the one last polled. */
  revision: number | null;
  /** Set once the job dropped its draft and began again: over a new transcript, or not. */
  restarted: "transcript" | "same" | null;
  /**
   * A job that has ended: its last draft, which stays up until notes newer than `notesAt` (when
   * the notes on the page were fetched) are loaded.
   */
  finished: { draft: string | null; notesAt: number } | null;
  /** 重新生成 was pressed on this page, and the job that starts has not been seen yet. */
  asked: boolean;
  /**
   * How the job is shown, settled once for each job. `stream`: its draft takes the page as it is
   * written (a first generation, one asked for here, a page opened onto a draft). `hold`: nobody
   * here asked for it and saved notes were on screen, so those stay until the new ones are
   * loaded. Null while it cannot be told yet.
   */
  show: "stream" | "hold" | null;
  /** The transcript before the job began; null when the page opened with the job under way. */
  before: number | null;
};

type Polled = Pick<Run, "state" | "draft" | "revision">;

const active = (state: Run["state"]) => state === "queued" || state === "generating";

/**
 * The run after another poll. Called while rendering, so that no render in between shows a
 * finished draft gone or typed out again. A draft only ever grows: one that does not continue
 * the last is the job starting over (the transcript gained speakers, or the first write-up was
 * rejected and is being rewritten). `saved`: whether there are saved notes, which are then on
 * the page (undefined while that is not known).
 */
function follow(run: Run, now: Polled, notesAt: number, saved: boolean | undefined): Run {
  const next = advance(run, now, notesAt, saved);
  if (!active(next.state))
    return next.revision === now.revision ? next : { ...next, revision: now.revision };
  if (next.show) return next;
  // A page that opens onto a job: a draft that is there before any saved notes is what it shows.
  const show = next.draft || saved === false ? "stream" : saved ? "hold" : null;
  return show ? { ...next, show } : next;
}

function advance(run: Run, now: Polled, notesAt: number, saved: boolean | undefined): Run {
  if (now.state !== run.state) {
    const finished = now.state === "ready" ? { draft: run.draft, notesAt } : null;
    if (!active(now.state) || active(run.state))
      return { ...run, ...now, restarted: null, finished, asked: false };
    // A job begins under the reader's eyes: what they are reading is not taken from them for a
    // rewrite they did not ask for (the transcript gained speakers, or was transcribed again).
    const show = run.asked ? "stream" : saved ? "hold" : null;
    return { ...now, restarted: null, finished, asked: false, show, before: run.revision };
  }
  if (now.draft === run.draft) return run;
  if (!run.draft) return { ...run, ...now };
  if (now.draft?.startsWith(run.draft)) return { ...run, draft: now.draft };
  return { ...run, ...now, restarted: now.revision === run.revision ? "same" : "transcript" };
}

/** What scrolls `el`: the nearest box that scrolls on its own (wide screens), or null: the page. */
function scrollBox(el: Element): Element | null {
  for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
    const { overflowY } = getComputedStyle(box);
    if (overflowY === "auto" || overflowY === "scroll") return box;
  }
  return null;
}

/**
 * Where a reader is in `el`: the share of it above the top edge of what they see, or, while its
 * beginning is still below that edge, how far below (`gap`).
 */
type Place = { share: number } | { gap: number };

const topEdge = (el: Element) => scrollBox(el)?.getBoundingClientRect().top ?? 0;

function placeIn(el: Element): Place {
  const box = el.getBoundingClientRect();
  const above = topEdge(el) - box.top;
  return above <= 0 || box.height <= 0
    ? { gap: -above }
    : { share: Math.min(1, above / box.height) };
}

/** Scrolls so that the reader is at `place` in `el`, whatever its length is now. */
function goTo(el: Element, place: Place): void {
  const box = el.getBoundingClientRect();
  const wanted = "gap" in place ? -place.gap : place.share * box.height;
  const top = wanted - (topEdge(el) - box.top);
  if (Math.abs(top) >= 1) (scrollBox(el) ?? window).scrollBy({ top, behavior: "instant" });
}

/**
 * Keeps the reader's place in `el` when what it holds is replaced (`version` changes): the same
 * share of the new text is above the top edge as was of the old. A class, because only
 * `getSnapshotBeforeUpdate` sees the page as it was before the change.
 */
class KeepPlace extends Component<{ el: RefObject<HTMLElement | null>; version: string | null }> {
  override getSnapshotBeforeUpdate(before: KeepPlace["props"]): Place | null {
    const el = this.props.el.current;
    const replaced = before.version !== null && this.props.version !== null;
    return el && replaced && before.version !== this.props.version ? placeIn(el) : null;
  }
  override componentDidUpdate(_props: unknown, _state: unknown, place: Place | null) {
    const el = this.props.el.current;
    if (el && place) goTo(el, place);
  }
  override render() {
    return null;
  }
}

/** Leave-or-stay question for unsaved edits. */
function DiscardDialog({
  open,
  title,
  leaveLabel,
  onStay,
  onLeave,
}: {
  open: boolean;
  title: string;
  leaveLabel: string;
  onStay: () => void;
  onLeave: () => void;
}) {
  return (
    <Dialog open={open} title={title} onClose={onStay}>
      <div className="dialog-actions">
        <button type="button" className="btn btn-gray" onClick={onStay}>
          继续编辑
        </button>
        <button type="button" className="btn btn-danger-soft" onClick={onLeave}>
          {leaveLabel}
        </button>
      </div>
    </Dialog>
  );
}

export function Notes({ video, onSeek }: { video: VideoDetail; onSeek: (ms: number) => void }) {
  const queryClient = useQueryClient();
  const n = video.notes;
  const hasAny = n.state !== "waiting" && n.state !== "unconfigured" && n.state !== "none";
  const notes = useQuery({ ...notesQuery(video.id), enabled: hasAny });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [conflict, setConflict] = useState(false);
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  // What the model has written so far takes the old notes' place while they are regenerated; its
  // thinking shows above that, and is gone once the notes are done.
  const live = n.state === "generating" ? video.notesDraft : null;
  const thinking = n.state === "generating" ? video.notesThinking : null;
  const polled = { state: n.state, draft: live, revision: video.transcriptInfo?.revision ?? null };
  const [seen, setSeen] = useState<Run>({
    ...polled,
    restarted: null,
    finished: null,
    asked: false,
    show: null,
    before: null,
  });
  const saved = notes.data === undefined ? undefined : notes.data !== null;
  const run = follow(seen, polled, notes.dataUpdatedAt, saved);
  if (run !== seen) setSeen(run);
  const readingEl = useRef<HTMLDivElement>(null);

  // When a generation finishes, fetch the new text. Until it has arrived the job's last draft
  // and its progress card stay as they are, so the page changes once: draft out, notes in.
  const { finished } = run;
  const awaiting = finished !== null && notes.dataUpdatedAt === finished.notesAt;
  const settling = awaiting && !notes.isError;
  useLayoutEffect(() => {
    if (!finished) return;
    // A request already on its way may have been answered before the notes were saved.
    const queryKey = keys.notes(video.id);
    void queryClient
      .cancelQueries({ queryKey })
      .then(() => queryClient.invalidateQueries({ queryKey }));
  }, [finished, queryClient, video.id]);

  // An edit kept from before this page was opened goes back into the editor as soon as the notes
  // are here. Based on notes that have changed since, it is never put over them unasked: the
  // editor opens on the question it asks whenever a save meets newer notes.
  const [restored, setRestored] = useState(false);
  const [lookedForKept, setLookedForKept] = useState(false);
  if (!lookedForKept && notes.data) {
    setLookedForKept(true);
    const kept = readKept(video.id);
    if (kept && kept.text !== notes.data.markdown) {
      setDraft(kept);
      setRestored(true);
      setConflict(kept.baseRevision !== notes.data.revision);
    }
  }

  const dirty = draft !== null && draft.text !== notes.data?.markdown;
  useEffect(() => {
    if (draft) keep(video.id, dirty ? draft : null);
  }, [draft, dirty, video.id]);

  // Into the editor by 编辑 and out of it again, the person stays at the part they were at: the
  // editor opens with the cursor in it, scrolled to what was being read, and the notes come back
  // at what the editor was last scrolled to (where it was not scrolled: exactly as they were).
  const editorEl = useRef<HTMLTextAreaElement>(null);
  const crossing = useRef<{ from: Place | null; top: number; back: Place | null }>({
    from: null,
    top: 0,
    back: null,
  });
  const editing = draft !== null;
  useLayoutEffect(() => {
    const way = crossing.current;
    if (!editing) {
      if (way.back && readingEl.current) goTo(readingEl.current, way.back);
      way.back = null;
      return;
    }
    const area = editorEl.current;
    if (!area) return;
    // An editor the page opened by itself (an edit brought back) takes no focus and moves nothing.
    if (way.from) {
      const share = "share" in way.from ? way.from.share : 0;
      area.focus({ preventScroll: true });
      // The cursor goes among the lines that show, so that typing does not jump to the end.
      const caret = area.value.lastIndexOf("\n", Math.round(share * area.value.length)) + 1;
      area.setSelectionRange(caret, caret);
      area.scrollTop = share * (area.scrollHeight - area.clientHeight);
    }
    way.top = area.scrollTop;
  }, [editing]);

  function edit(from: NotesData) {
    crossing.current.from = readingEl.current ? placeIn(readingEl.current) : { gap: 0 };
    setDraft({ text: from.markdown, baseRevision: from.revision });
  }
  const leaving = useBlocker({
    shouldBlockFn: () => dirty,
    enableBeforeUnload: () => dirty,
    withResolver: true,
  });

  const save = useMutation({
    mutationFn: (d: Draft) =>
      api("updateNotes", {
        params: { id: video.id },
        body: { markdown: d.text, baseRevision: d.baseRevision },
      }),
    onSuccess: (saved) => {
      queryClient.setQueryData<NotesData | null>(keys.notes(video.id), saved);
      stopEditing();
      void queryClient.invalidateQueries({ queryKey: keys.video(video.id) });
      toast.success("笔记已保存");
    },
    onError: (e) => {
      if (isApiError(e, "conflict")) setConflict(true);
      else toast.error(`保存失败：${describeError(e, { not_found: "笔记已不存在" })}`);
    },
  });

  const regenerate = useMutation({
    mutationFn: () => api("regenerateNotes", { params: { id: video.id } }),
    onMutate: () => setSeen((r) => ({ ...r, asked: true })),
    onSuccess: (summary) => {
      setConfirmRegenerate(false);
      applySummary(queryClient, summary);
      toast.success("已开始重新生成笔记");
    },
    onError: (e) => {
      setSeen((r) => ({ ...r, asked: false }));
      setConfirmRegenerate(false);
      toast.error(
        describeError(e, {
          conflict: "现在不能重新生成：转录还没完成，或笔记正在生成",
          validation_failed: "还没有配置写笔记的模型，请先到设置里填写",
          limit_reached: "操作太频繁，请稍后再试",
        }),
      );
    },
  });

  async function reloadLatest() {
    const result = await notes.refetch();
    if (result.data) stopEditing();
  }

  async function overwriteWithMine() {
    if (!draft) return;
    const result = await notes.refetch();
    if (result.data) save.mutate({ text: draft.text, baseRevision: result.data.revision });
  }

  // The notes there are go for good (no history, no undo), and the button is a bare icon next to
  // 编辑 and 复制: it asks first. With no notes yet (a first generation failed) nothing is lost.
  function askRegenerate() {
    if (notes.data === null) regenerate.mutate();
    else setConfirmRegenerate(true);
  }

  async function copy(markdown: string) {
    try {
      await navigator.clipboard.writeText(markdown);
      showToast("已复制", { tone: "success", icon: "content_copy" });
    } catch {
      toast.error("复制失败，请手动选中复制");
    }
  }

  /** Out of the editor for good: saved, given up, or replaced by the latest. The kept copy goes too. */
  function stopEditing() {
    const way = crossing.current;
    const area = editorEl.current;
    if (area) {
      const room = area.scrollHeight - area.clientHeight;
      const scrolled = room > 0 && Math.abs(area.scrollTop - way.top) > 2;
      way.back = scrolled ? { share: Math.min(1, area.scrollTop / room) } : way.from;
    }
    way.from = null;
    keep(video.id, null);
    setDraft(null);
    setRestored(false);
    setConflict(false);
    setConfirmCancel(false);
  }

  const running = active(n.state);
  // A rewrite nobody here asked for is written out of sight: the saved notes stay, under one
  // line that says so, and give way to the new ones in a single step.
  const hold = run.show === "hold" && (running || awaiting);
  const holdLine = hold && (running || settling);
  const moved = run.before !== null && polled.revision !== null && polled.revision !== run.before;
  const writing = hold ? null : live || (awaiting ? finished.draft : null) || null;
  const shownDraft = useReveal(writing);
  const reading = notes.data && !draft && !writing ? notes.data : null;
  const progress = n.state === "generating" ? n.progress : 100;
  const restarted =
    run.restarted === "transcript"
      ? "转录更新了，笔记从头重写。"
      : run.restarted
        ? "笔记从头重写。"
        : "";
  const replacing = writing
    ? notes.data
      ? "写完会自动整理，替换旧版本。"
      : "写完会自动整理。"
    : notes.data
      ? "生成完成后会替换下面的旧版本。"
      : "";

  return (
    <section className="notes" aria-label="笔记">
      <div className="notes-head">
        <div className="notes-title">
          <span className="eyebrow only-wide">笔记</span>
          {reading ? (
            <span className="notes-meta" title={reading.model ?? undefined}>
              {reading.edited ? "已编辑" : "AI 生成"}
              {reading.model ? <span className="only-wide"> · {reading.model}</span> : null} ·{" "}
              {formatRelative(reading.updatedAt)}
            </span>
          ) : null}
        </div>
        {reading ? (
          <div className="notes-tools">
            <button
              type="button"
              className="tool-btn"
              aria-label="编辑"
              title="编辑"
              onClick={() => edit(reading)}
            >
              <Icon name="edit" />
            </button>
            {n.state === "ready" && !hold ? (
              <button
                type="button"
                className="tool-btn"
                aria-label="重新生成"
                title="重新生成"
                onClick={askRegenerate}
                disabled={regenerate.isPending}
              >
                <Icon name="autorenew" />
              </button>
            ) : null}
            <button
              type="button"
              className="tool-btn"
              aria-label="复制笔记"
              title="复制笔记"
              onClick={() => void copy(reading.markdown)}
            >
              <Icon name="content_copy" />
            </button>
          </div>
        ) : null}
      </div>

      {n.state === "waiting" ? <p className="notes-empty">转录完成后会自动生成笔记。</p> : null}

      {n.state === "unconfigured" ? (
        <div className="notes-empty">
          <p>还没有配置写笔记的模型，所以不会生成笔记。</p>
          <Link to="/settings" hash="providers" className="btn btn-tinted btn-sm">
            <Icon name="key" />
            去设置
          </Link>
        </div>
      ) : null}

      {n.state === "none" ? (
        <div className="notes-empty">
          <p>转录完成时还没有配置写笔记的模型，所以还没有笔记。</p>
          <button
            type="button"
            className="btn btn-tinted btn-sm"
            onClick={() => regenerate.mutate()}
            disabled={regenerate.isPending}
          >
            <Icon name="auto_awesome" />
            生成笔记
          </button>
        </div>
      ) : null}

      {holdLine ? (
        <div className="notes-progress">
          <div className="notes-progress-line" role="status">
            <b>{moved ? "转录更新了，" : ""}正在重写笔记，写完自动替换</b>
          </div>
        </div>
      ) : running || settling ? (
        <div className="notes-progress">
          {/* Announce the phase only; the visible count changes every second. */}
          <span className="sr-only" role="status">
            {n.state === "queued"
              ? "笔记排队中"
              : progress >= 90
                ? "正在整理笔记"
                : writing
                  ? "正在写笔记"
                  : thinking
                    ? "正在深度思考"
                    : "正在生成笔记"}
          </span>
          <div className="notes-progress-line" aria-hidden="true">
            <b>
              {n.state === "queued"
                ? "笔记排队中…"
                : notesWritingLabel(progress, writing, thinking)}
            </b>
            {restarted || replacing ? (
              <span>
                {restarted}
                {replacing}
              </span>
            ) : null}
          </div>
          {n.state === "queued" ? null : <ProgressBar value={progress} label="笔记进度" />}
        </div>
      ) : null}

      {thinking && !draft && !hold ? (
        <Thinking text={thinking} done={live !== null && live !== ""} />
      ) : null}

      {n.state === "failed" ? (
        <div className="note note-error notes-alert" role="alert">
          <Icon name="error" />
          <span className="note-text">
            笔记生成失败：{describeJobError(n.error.code)}
            {n.error.detail ? (
              <LongText className="job-detail" text={n.error.detail} lines={3} />
            ) : null}
          </span>
          {isSettingsProblem(n.error.code) ? (
            <Link to="/settings" hash="providers" className="btn btn-card btn-sm">
              去设置
            </Link>
          ) : null}
          <button
            type="button"
            className="btn btn-card btn-sm"
            onClick={askRegenerate}
            disabled={regenerate.isPending}
          >
            重新生成
          </button>
        </div>
      ) : null}

      {n.state === "ready" && n.stale && !draft ? (
        <div className="note note-warn notes-alert">
          <Icon name="history" />
          <span className="note-text">转录更新过，这份笔记可能过时了。</span>
          <button
            type="button"
            className="btn btn-card btn-sm"
            onClick={askRegenerate}
            disabled={regenerate.isPending}
          >
            重新生成
          </button>
        </div>
      ) : null}

      {notes.isPending && hasAny && !writing && !settling ? (
        <Loading label="正在载入笔记…" />
      ) : null}
      {notes.isError ? (
        <ErrorNote message={describeError(notes.error)} onRetry={() => void notes.refetch()} />
      ) : null}

      {reading ? (
        <div ref={readingEl} className="notes-reading">
          <Markdown source={reading.markdown} onSeek={onSeek} />
        </div>
      ) : null}
      <KeepPlace
        el={readingEl}
        version={reading ? `${reading.revision}${holdLine ? " held" : ""}` : null}
      />

      {shownDraft && !draft ? (
        <div className="notes-writing" aria-busy="true">
          <Markdown source={tidyDraftTail(shownDraft)} onSeek={onSeek} />
        </div>
      ) : null}

      {notes.data === null && !running && !awaiting && n.state !== "failed" ? (
        <p className="notes-empty">还没有笔记。</p>
      ) : null}

      {draft ? (
        <form
          className="notes-editor"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(draft);
          }}
        >
          {conflict ? (
            <div className="notes-conflict" role="alert">
              <p>
                笔记在别处有了新版本（可能是 AI 重新生成，或你在另一个窗口改过）。你的修改还在下面。
              </p>
              <div className="notes-editor-actions">
                <button
                  type="button"
                  className="btn btn-gray btn-sm"
                  onClick={() => void reloadLatest()}
                >
                  载入最新版本（放弃我的修改）
                </button>
                <button
                  type="button"
                  className="btn btn-gray btn-sm"
                  onClick={() => void overwriteWithMine()}
                >
                  用我的版本覆盖
                </button>
              </div>
            </div>
          ) : null}
          {restored && !conflict ? (
            <div className="note note-ok">
              <Icon name="history" />
              <span className="note-text">这是上次没保存的修改，已经恢复。</span>
              <button
                type="button"
                className="btn btn-card btn-sm"
                onClick={() => setConfirmCancel(true)}
                disabled={save.isPending}
              >
                放弃
              </button>
            </div>
          ) : null}
          <label className="sr-only" htmlFor="notes-draft">
            笔记 Markdown
          </label>
          <textarea
            id="notes-draft"
            ref={editorEl}
            value={draft.text}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            onKeyDown={(e) => {
              // ⌘S / Ctrl+S saves the notes; the browser would offer to save the web page.
              if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== "s") return;
              e.preventDefault();
              if (dirty && !save.isPending) save.mutate(draft);
            }}
            rows={18}
            maxLength={200_000}
            spellCheck={false}
          />
          <p className="notes-hint">支持 Markdown；写成 [mm:ss] 的时间戳可以点击跳转。</p>
          <div className="notes-editor-actions">
            <button type="submit" className="btn btn-primary" disabled={save.isPending || !dirty}>
              {save.isPending ? "保存中…" : "保存"}
            </button>
            <button
              type="button"
              className="btn btn-gray"
              onClick={() => (dirty ? setConfirmCancel(true) : stopEditing())}
              disabled={save.isPending}
            >
              取消
            </button>
          </div>
        </form>
      ) : null}

      <ConfirmDialog
        open={confirmRegenerate}
        title="重新生成笔记？"
        body={
          notes.data?.edited
            ? "你改过这份笔记。重新生成会用 AI 的新版本覆盖你的修改。"
            : "会用新生成的版本替换现在的笔记，旧版本不保留。"
        }
        confirmLabel={notes.data?.edited ? "覆盖并重新生成" : "重新生成"}
        icon="autorenew"
        busy={regenerate.isPending}
        onConfirm={() => regenerate.mutate()}
        onClose={() => setConfirmRegenerate(false)}
      />
      <DiscardDialog
        open={confirmCancel}
        title="放弃未保存的修改？"
        leaveLabel="放弃"
        onStay={() => setConfirmCancel(false)}
        onLeave={stopEditing}
      />
      <DiscardDialog
        open={leaving.status === "blocked"}
        title="笔记还没保存，确定离开吗？"
        leaveLabel="离开"
        onStay={() => leaving.reset?.()}
        onLeave={() => leaving.proceed?.()}
      />
    </section>
  );
}
