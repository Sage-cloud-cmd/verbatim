import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useBlocker } from "@tanstack/react-router";
import type { Notes as NotesData, VideoDetail } from "@verbatim/contract";
import { useLayoutEffect, useState } from "react";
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

/** What the notes area remembers of a notes job from one poll to the next. */
type Run = {
  state: VideoDetail["notes"]["state"];
  /** The draft as last polled; null outside `generating`. */
  draft: string | null;
  /** The transcript the draft on screen is written from. */
  revision: number | null;
  /** Set once the job dropped its draft and began again: over a new transcript, or not. */
  restarted: "transcript" | "same" | null;
  /**
   * A job that has ended: its last draft, which stays up until notes newer than `notesAt` (when
   * the notes on the page were fetched) are loaded.
   */
  finished: { draft: string | null; notesAt: number } | null;
};

/**
 * The run after another poll. Called while rendering, so that no render in between shows a
 * finished draft gone or typed out again. A draft only ever grows: one that does not continue
 * the last is the job starting over (the transcript gained speakers, or the first write-up was
 * rejected and is being rewritten).
 */
function follow(run: Run, now: Pick<Run, "state" | "draft" | "revision">, notesAt: number): Run {
  if (now.state !== run.state) {
    const finished = now.state === "ready" ? { draft: run.draft, notesAt } : null;
    return { ...now, restarted: null, finished };
  }
  if (now.draft === run.draft) return run;
  if (!run.draft) return { ...run, ...now };
  if (now.draft?.startsWith(run.draft)) return { ...run, draft: now.draft };
  return { ...run, ...now, restarted: now.revision === run.revision ? "same" : "transcript" };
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
  const [seen, setSeen] = useState<Run>({ ...polled, restarted: null, finished: null });
  const run = follow(seen, polled, notes.dataUpdatedAt);
  if (run !== seen) setSeen(run);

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

  const dirty = draft !== null && draft.text !== notes.data?.markdown;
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
      setDraft(null);
      setConflict(false);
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
    onSuccess: (summary) => {
      setConfirmRegenerate(false);
      applySummary(queryClient, summary);
      toast.success("已开始重新生成笔记");
    },
    onError: (e) => {
      setConfirmRegenerate(false);
      toast.error(
        describeError(e, {
          conflict: "现在不能重新生成：转录还没完成，或笔记正在生成",
          validation_failed: "还没有配置 LLM，请先到设置里填写",
          limit_reached: "操作太频繁，请稍后再试",
        }),
      );
    },
  });

  async function reloadLatest() {
    const result = await notes.refetch();
    if (result.data) {
      setDraft(null);
      setConflict(false);
    }
  }

  async function overwriteWithMine() {
    if (!draft) return;
    const result = await notes.refetch();
    if (result.data) save.mutate({ text: draft.text, baseRevision: result.data.revision });
  }

  function askRegenerate() {
    if (notes.data?.edited) setConfirmRegenerate(true);
    else regenerate.mutate();
  }

  async function copy(markdown: string) {
    try {
      await navigator.clipboard.writeText(markdown);
      showToast("已复制 Markdown", { tone: "success", icon: "content_copy" });
    } catch {
      toast.error("复制失败，请手动选中复制");
    }
  }

  function stopEditing() {
    setDraft(null);
    setConflict(false);
    setConfirmCancel(false);
  }

  const running = n.state === "queued" || n.state === "generating";
  const writing = live || (awaiting ? finished.draft : null) || null;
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
              onClick={() => setDraft({ text: reading.markdown, baseRevision: reading.revision })}
            >
              <Icon name="edit" />
            </button>
            {n.state === "ready" ? (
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
              aria-label="复制 Markdown"
              title="复制 Markdown"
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
          <p>还没有配置 LLM，所以不会生成笔记。</p>
          <Link to="/settings" hash="providers" className="btn btn-tinted btn-sm">
            <Icon name="key" />
            去配置 LLM
          </Link>
        </div>
      ) : null}

      {n.state === "none" ? (
        <div className="notes-empty">
          <p>转录完成时还没有配置 LLM，所以还没有笔记。</p>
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

      {running || settling ? (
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

      {thinking && !draft ? <Thinking text={thinking} done={live !== null && live !== ""} /> : null}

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

      {reading ? <Markdown source={reading.markdown} onSeek={onSeek} /> : null}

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
          <label className="sr-only" htmlFor="notes-draft">
            笔记 Markdown
          </label>
          <textarea
            id="notes-draft"
            value={draft.text}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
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
        body="你改过这份笔记。重新生成会用 AI 的新版本覆盖你的修改。"
        confirmLabel="覆盖并重新生成"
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
