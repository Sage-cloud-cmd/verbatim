/**
 * AI 笔记面板的状态判定。**纯函数、无 React、无 DOM**，可被 node --test 直接加载。
 *
 * 这一块的状态多到必须先摆平再写界面：任务可能还没转录成功、笔记可能没有、
 * 有的那份可能只是本地机械提纲、后台可能正跑着一个长视频任务、那个任务可能已经
 * 失败、用户还可能正在编辑。老详情页把这些判断散在 6 个 if 里（`renderSummary`
 * 内一处、轮询回调一处、按钮 disabled 各一处），于是出现过「后台任务在跑，
 * 界面却显示空状态并邀请你再生成一次」这种自相矛盾的画面。
 *
 * 这里把它收成**一个函数、一次判定、一个结果**：界面只 switch 一次。
 * 判定顺序本身就是产品决策，写在下面 `deriveNotesView` 的注释里，
 * 有单测逐条钉住（frontend/tests/notes-state.test.ts）。
 */
import type { SummaryJob } from "../api/detail";

/** 面板此刻该长什么样。八选一，互斥。 */
export type NotesView =
  /** 任务没成功（排队 / 处理中 / 失败），笔记这件事根本谈不上。 */
  | "disabled"
  /** 正在编辑已有的笔记。 */
  | "editing"
  /** 后台任务（长视频）排队或运行中，界面显示进度卡。 */
  | "generating_background"
  /** 生成请求尚未返回，暂时不知道会同步完成还是进入后台。 */
  | "requesting"
  /** 后台任务失败，且手上没有任何笔记可看。 */
  | "job_failed"
  /** 有笔记，但它是「AI 没配置/没成功」时的本地确定性提纲。 */
  | "local_fallback"
  /** 有一份 AI 生成或用户编辑过的笔记。 */
  | "ready"
  /** 没有笔记。 */
  | "empty";

/**
 * 判定只需要任务的这三个字段。刻意不收 `TaskDetail` 全量：
 * 参数越窄，单测越好写，将来加字段也不会顺手把它掺进判据里。
 */
export interface NotesTaskFacts {
  status: string;
  summary_md: string;
  /** 服务端 `classify_notes_summary`：none / local_fallback / ai_or_edited。 */
  summary_mode: string;
}

/** 前端此刻正在做的事。两件都由面板自己掌握，与服务端无关。 */
export interface NotesPendingFacts {
  /** 一次 `POST /summary` 正在飞（`useAsyncAction` 的 pending）。 */
  generating: boolean;
  /** 编辑器开着。 */
  editing: boolean;
}

/** 后台任务此刻是否还活着。queued/running 之外都算落定。 */
export function isJobActive(job: SummaryJob | null | undefined): boolean {
  return job?.status === "queued" || job?.status === "running";
}

/**
 * 面板状态。
 *
 * 顺序即产品决策，逐条说明为什么是这个次序：
 *
 *   1. `disabled` 最优先 —— 任务没成功时，其余一切都不成立。哪怕数据库里
 *      还留着上一版的笔记，也不该在一条失败任务上邀请用户去编辑它。
 *   2. `editing` 次之 —— 用户手上有未保存的文字。此刻后台就算跑完了，
 *      也**不许**把编辑器换掉（那等于替他丢弃输入）。界面另有一条提示负责说
 *      「有新版本」，但决定权在他。
 *   3. `generating_background` 高于 `requesting` —— 202 之后本地的
 *      `pending` 会先落回 false，而任务还在服务端跑。以后台任务为准，
 *      刷新页面也能接上（服务端是唯一真相）。
 *   4. `job_failed` 只在**手上没有笔记**时独占整块 —— 有旧笔记时，
 *      让用户继续读那份比给他一张红卡片有用；失败原因由 ready 状态里的
 *      通告条负责讲，不会被吞掉。
 *   5. `local_fallback` 在 `ready` 之前 —— 两者都「有笔记」，但本地提纲必须
 *      如实说明自己不是 AI 笔记。老实现在 AI 失败时把机械稿静默存成
 *      summary_md，页面照样当 AI 笔记展示，这正是服务端后来加
 *      `summary_mode` 要解决的问题；前端不接住等于白加。
 */
export function deriveNotesView(
  task: NotesTaskFacts | null | undefined,
  job: SummaryJob | null | undefined,
  pending: NotesPendingFacts,
): NotesView {
  if (!task || task.status !== "success") return "disabled";
  const summary = (task.summary_md || "").trim();

  if (pending.editing && summary) return "editing";
  if (isJobActive(job)) return "generating_background";
  if (pending.generating) return "requesting";
  if (job?.status === "failed" && !summary) return "job_failed";
  if (!summary) return "empty";
  return task.summary_mode === "local_fallback" ? "local_fallback" : "ready";
}

/**
 * 进度条要显示的百分比。
 *
 * 服务端在跑完之前把 progress 压在 ≤96，避免出现「100% 了还在转」。
 * 这里只做两件事：夹到 0–100，以及**成功即 100**——job 落定为 success 时
 * 服务端最后一次写入未必是 100，界面上停在 96 会让人以为它卡住了。
 */
export function jobPercent(job: SummaryJob | null | undefined): number {
  if (!job) return 0;
  if (job.status === "success") return 100;
  const value = Number(job.progress);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

/** 同一后台任务的进度与步数只前进；新任务重新从它自己的起点开始。 */
export function advanceSummaryProgress(previous: SummaryJob | null, next: SummaryJob | null): SummaryJob | null {
  if (!next || !previous || previous.id !== next.id) return next;
  return {
    ...next,
    progress: Math.max(jobPercent(previous), jobPercent(next)),
    completed_steps: Math.max(previous.completed_steps, next.completed_steps),
    total_steps: Math.max(previous.total_steps, next.total_steps),
    stage: next.completed_steps < previous.completed_steps && isJobActive(next) ? previous.stage : next.stage,
  };
}

/**
 * 进度卡上那行字。stage 由服务端给（「分析第 3/7 段转录」这类），
 * 拿不到时按状态兜底——空字符串会让卡片看起来像坏了。
 */
export function jobStageLabel(job: SummaryJob | null | undefined): string {
  const stage = (job?.stage || "").trim();
  if (stage) return stage;
  if (job?.status === "queued") return "排队中，等待空闲的生成位";
  if (job?.status === "running") return "正在生成";
  return "后台生成";
}

/**
 * 三种总结模板。值必须与服务端 `SUMMARY_TEMPLATES` 的键逐字一致，
 * 否则 POST 会被 400「总结模板无效」挡回来。
 */
export const NOTE_TEMPLATES = [
  { value: "general", label: "通用", hint: "结构化要点，适合大多数内容" },
  { value: "meeting", label: "会议纪要", hint: "议题、行动项表格、待定问题" },
  { value: "study", label: "学习笔记", hint: "知识点分层、对比表、术语表" },
] as const;

export type NoteTemplate = (typeof NOTE_TEMPLATES)[number]["value"];

export function templateLabel(value: string): string {
  return NOTE_TEMPLATES.find((item) => item.value === value)?.label ?? "通用";
}

/**
 * 笔记正文里的第一个标题，用作面板标题。
 *
 * 目标稿的右栏顶部是一行大字标题，它**就是笔记自己的标题**（`# …` 或 `## …`），
 * 不是任务名。取出来之后正文里那一行要被去掉，否则同一句话在同一屏出现两次。
 * 取不到（笔记直接从正文开写）就返回 null，由调用方回落到任务标题。
 */
export function splitNoteHeading(markdown: string): { heading: string | null; body: string } {
  const text = String(markdown ?? "");
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (!line.trim()) continue;
    const match = /^(#{1,2})\s+(.+?)\s*$/.exec(line);
    if (!match?.[2]) return { heading: null, body: text };
    const rest = lines.slice(index + 1).join("\n");
    return { heading: match[2], body: rest };
  }
  return { heading: null, body: text };
}
