/**
 * 转录详情页的后端契约层。
 *
 * 这里是详情页与服务端之间**唯一**的接触面：19 个端点、它们的请求体、
 * 响应体、乐观锁字段与已知的 409/429 语义全部写成 TypeScript 类型。
 * T2–T5 各批只从本文件取函数，不再自己拼 URL、拼 body——老 detail.js 把
 * fetch 散在 2014 行里，同一个乐观锁字段在四处各写一遍，漂移无从发现。
 *
 * 三条硬约定（后续批次一律遵守）：
 *
 *   1. **下载必须走 `download()`**（api/client.ts）。老代码建一个 `<a download>`
 *      点一下就弹绿色成功，401/409/500 时用户看到的仍是「导出成功」。
 *      本文件只导出 `downloadExport` / `downloadConversation` 两个 async 函数，
 *      不导出裸 URL，从源头上堵死「假成功」。
 *      唯一的例外是 `mediaUrl()`——它是 <video src>，不是下载。
 *
 *   2. **乐观锁字段必须透传**。服务端有 4 把锁：
 *        expected_title_revision   ← task.title_revision
 *        expected_content_revision ← task.content_revision
 *        expected_mindmap_revision ← task.mindmap_revision
 *        expected_summary_signature← task.mindmap_source_signature（笔记正文的 24 位签名）
 *      每个写操作的响应都带回新的锁值，调用方**必须**把它写回本地 state，
 *      否则下一次写必然 409。为此本文件用 `DerivativeMeta` 把这四个派生字段
 *      收成一个类型，凡是会更新它们的响应都 extends 它，漏接就编译不过。
 *
 *   3. **AI 类端点要带用户自己的 key**。`aiHeaders(user)` 见 api/ai.ts，
 *      本文件里凡是参数含 `ai` 的函数都要求调用方传进来。
 */
import { api, download, type RequestOptions } from "./client";
import type { TaskStatus } from "./tasks";

/* ── 基本形状 ──────────────────────────────────────────────────────────── */

export interface Segment {
  start: number;
  end: number;
  text: string;
}

export interface Chapter {
  title: string;
  start: number;
  end: number;
  summary: string;
}

/** 服务端 `derivative_meta()` 注入的 4 个派生字段（core.py）。 */
export interface DerivativeMeta {
  content_revision: number;
  mindmap_revision: number;
  /** 当前 summary_md 的 24 位 hex 签名，同时也是 PATCH 笔记/导图时的锁值。 */
  mindmap_source_signature: string;
  summary_mode: string;
}

export interface MindmapNode {
  label: string;
  text: string;
}

export interface MindmapState {
  nodes?: Record<string, MindmapNode>;
  positions?: Record<string, { dx: number; dy: number }>;
  [key: string]: unknown;
}

/** `GET /api/tasks/{id}` 的完整任务对象。 */
export interface TaskDetail extends DerivativeMeta {
  id: string;
  title: string;
  title_revision: number;
  title_user_edited: boolean;
  status: TaskStatus;
  asr_engine?: string;
  asr_fallbacks?: { provider: string; kind: string }[];
  subtitle_origin?: string;
  source_type: string;
  source: string | null;
  duration: number | null;
  language: string | null;
  media_path: string | null;
  segments: Segment[];
  translations: string[];
  translation_lang: string | null;
  translation_generation: string | null;
  translation_visible: boolean;
  paragraphs: number[];
  summary_md: string;
  chapters: Chapter[];
  mindmap: MindmapState;
  error: string | null;
  updated_at: string | null;
  imported_transcript?: boolean;
}

const id = encodeURIComponent;

/* ── 1. 任务本体 ───────────────────────────────────────────────────────── */

/**
 * `GET /api/tasks/{id}`
 *
 * 轮询用（silent401）：401 时只抛错不跳登录页，避免后台请求把正在阅读的
 * 用户踢走。首屏加载则要跳转，所以 `silent` 是显式参数而不是写死。
 */
export function fetchTask(
  taskId: string,
  options: { silent401?: boolean; signal?: AbortSignal } = {},
): Promise<TaskDetail> {
  const request: RequestOptions = {};
  if (options.silent401 !== undefined) request.silent401 = options.silent401;
  if (options.signal) request.signal = options.signal;
  return api<TaskDetail>(`/api/tasks/${id(taskId)}`, request);
}

export interface RenameTaskResult {
  id: string;
  title: string;
  title_revision: number;
  updated_at: string;
}

/**
 * `PATCH /api/tasks/{id}` —— 重命名。
 * 409：「名称已在其他页面修改，本次没有覆盖；请刷新后重试」。
 * 注意标题没变时服务端直接返回、不写库，`title_revision` 也不会涨。
 */
export function renameTask(
  taskId: string,
  title: string,
  expectedTitleRevision: number,
): Promise<RenameTaskResult> {
  return api<RenameTaskResult>(`/api/tasks/${id(taskId)}`, {
    method: "PATCH",
    body: { title, expected_title_revision: expectedTitleRevision },
  });
}

/**
 * `PATCH /api/tasks/{id}/segments/{index}` —— 编辑一条转录片段。
 *
 * ⚠ 这是一次**级联失效**：服务端会把 paragraphs / summary_md / chapters /
 * mindmap 全部清空，并把该 index 的译文置空。响应一次性带回全部被重置的字段，
 * 调用方必须整体接住（下面的返回类型就是那 10 个字段），只更新 segment
 * 会让页面上残留一份已经作废的笔记。
 */
export interface SegmentUpdateResult extends DerivativeMeta {
  segment: Segment;
  translations: string[];
  translation_lang: string | null;
  translation_generation: string | null;
  translation_visible: boolean;
  paragraphs: number[];
  summary_md: string;
  chapters: Chapter[];
  mindmap: MindmapState;
  updated_at: string;
}

export function updateSegment(
  taskId: string,
  index: number,
  text: string,
  expectedContentRevision: number,
): Promise<SegmentUpdateResult> {
  return api<SegmentUpdateResult>(`/api/tasks/${id(taskId)}/segments/${index}`, {
    method: "PATCH",
    body: { text, expected_content_revision: expectedContentRevision },
  });
}

/**
 * `GET /api/tasks/{id}/media` —— 媒体流地址。
 * 这是给 `<video src>` 用的，不是下载，所以这里返回 URL 而不是 fetch。
 * 服务端做了 upload_dir 越界校验。
 */
export function mediaUrl(taskId: string): string {
  return `/api/tasks/${id(taskId)}/media`;
}

/* ── 2. AI 摘要与后台任务 ─────────────────────────────────────────────── */

export type SummaryTemplate = "general" | "meeting" | "study";
export type SummaryJobStatus = "queued" | "running" | "success" | "failed";

export interface SummaryJob {
  id: string;
  task_id: string;
  template: string;
  content_revision: number;
  status: SummaryJobStatus;
  stage: string | null;
  progress: number;
  completed_steps: number;
  total_steps: number;
  error: string | null;
  created_at: string | null;
  started_at: string | null;
  updated_at: string | null;
  finished_at: string | null;
}

/** 同步返回（短内容、或 scope=chapters 的纯本地算法）。 */
export interface SummarySyncResult extends DerivativeMeta {
  summary_md?: string;
  chapters: Chapter[];
  background?: undefined;
}

/** 202：长内容转后台。`created === false` 表示复用了已经在跑的任务。 */
export interface SummaryJobResult {
  job: SummaryJob;
  background: true;
  created: boolean;
}

export type SummaryResult = SummarySyncResult | SummaryJobResult;

export function isBackgroundSummary(result: SummaryResult): result is SummaryJobResult {
  return (result as SummaryJobResult).background === true;
}

/**
 * `POST /api/tasks/{id}/summary`
 *
 * 三条分支（服务端决定，前端只能读结果）：
 *   scope=chapters → 纯本地算法，200，不调 AI
 *   短内容         → 同步调 AI，200
 *   长内容 + 有 AI → 202 `{job, background:true, created}`
 * 429 = 限流（每用户同时 1 个、全局 10 个）。
 */
export function generateSummary(
  taskId: string,
  options: { template?: SummaryTemplate; scope?: "all" | "chapters"; aiHeaders?: Record<string, string> } = {},
): Promise<SummaryResult> {
  const template = options.template ?? "general";
  const scope = options.scope === "chapters" ? "&scope=chapters" : "";
  return api<SummaryResult>(`/api/tasks/${id(taskId)}/summary?template=${id(template)}${scope}`, {
    method: "POST",
    ...(options.aiHeaders ? { headers: options.aiHeaders } : {}),
  });
}

/**
 * `GET /api/tasks/{id}/summary-job`
 * 轮询 1500ms，仅当 status 是 queued/running 时继续；网络错误不中断轮询
 * （后台任务的真相在服务端，一次请求失败不代表它停了）。
 */
export function fetchSummaryJob(
  taskId: string,
  signal?: AbortSignal,
): Promise<{ job: SummaryJob | null }> {
  return api<{ job: SummaryJob | null }>(`/api/tasks/${id(taskId)}/summary-job`, {
    silent401: true,
    ...(signal ? { signal } : {}),
  });
}

export interface SummaryUpdateResult extends DerivativeMeta {
  summary_md: string;
  updated_at: string;
}

/**
 * `PATCH /api/tasks/{id}/summary` —— 手动编辑笔记。
 * 两把锁一起验：字幕版本（content_revision）与笔记签名（24 位 hex）。
 * 签名对不上 = 笔记在别处被改过，服务端 409 且不覆盖。
 */
export function updateSummary(
  taskId: string,
  summaryMd: string,
  expectedContentRevision: number,
  expectedSummarySignature: string,
): Promise<SummaryUpdateResult> {
  return api<SummaryUpdateResult>(`/api/tasks/${id(taskId)}/summary`, {
    method: "PATCH",
    body: {
      summary_md: summaryMd,
      expected_content_revision: expectedContentRevision,
      expected_summary_signature: expectedSummarySignature,
    },
  });
}

/* ── 3. AI 问答与对话线程 ─────────────────────────────────────────────── */

export interface ChatThread {
  id: string;
  title: string;
  message_count: number;
  content_revision: number;
  /** 线程基于的字幕版本与当前任务不一致 → 只读。 */
  stale: boolean;
  remaining_seconds: number;
  expires_soon: boolean;
  updated_at: string | null;
}

export interface ChatMessage {
  id?: string;
  role: "user" | "assistant";
  content: string;
  followups?: string[];
  citations?: number[];
  created_at?: string | null;
}

export interface AskResult {
  answer: string;
  /** 'local' = AI 不可用，退化成转录检索。界面要如实说明，不能假装是 AI 回答。 */
  mode: string;
  followups: string[];
  citations: number[];
  thread: ChatThread;
  user_message: ChatMessage;
  assistant_message: ChatMessage;
}

/**
 * `POST /api/tasks/{id}/questions`
 *
 * 线程创建是**隐式**的：不传 thread_id 服务端就新建一条（标题取问题前 36 字）。
 * `POST /api/tasks/{id}/conversations` 那个端点详情页从不调用，这里也不导出。
 * 409：线程基于旧字幕 → 只读，需新建对话。
 */
export function askQuestion(
  taskId: string,
  payload: {
    question: string;
    threadId?: string | null;
    focusTime?: number | null;
    focusLabel?: string | null;
  },
  aiHeaders?: Record<string, string>,
): Promise<AskResult> {
  const body: Record<string, unknown> = { question: payload.question };
  if (payload.threadId) body["thread_id"] = payload.threadId;
  if (payload.focusTime !== null && payload.focusTime !== undefined) {
    body["focus_time"] = payload.focusTime;
  }
  if (payload.focusLabel) body["focus_label"] = payload.focusLabel;
  return api<AskResult>(`/api/tasks/${id(taskId)}/questions`, {
    method: "POST",
    body,
    ...(aiHeaders ? { headers: aiHeaders } : {}),
  });
}

export function listConversations(
  taskId: string,
  signal?: AbortSignal,
): Promise<{ items: ChatThread[]; retention_hours: number }> {
  return api(`/api/tasks/${id(taskId)}/conversations`, {
    silent401: true,
    ...(signal ? { signal } : {}),
  });
}

export function fetchConversation(
  taskId: string,
  threadId: string,
  signal?: AbortSignal,
): Promise<{ thread: ChatThread; messages: ChatMessage[] }> {
  return api(`/api/tasks/${id(taskId)}/conversations/${id(threadId)}`, {
    silent401: true,
    ...(signal ? { signal } : {}),
  });
}

export function deleteConversation(taskId: string, threadId: string): Promise<{ deleted: boolean }> {
  return api(`/api/tasks/${id(taskId)}/conversations/${id(threadId)}`, { method: "DELETE" });
}

/** 清空该任务的全部对话。老详情页没有这个入口，端点是有的。 */
export function deleteAllConversations(taskId: string): Promise<{ deleted: number }> {
  return api(`/api/tasks/${id(taskId)}/conversations`, { method: "DELETE" });
}

/** 导出对话 Markdown。走 download()——先校验状态码再落盘，杜绝假成功。 */
export function downloadConversation(taskId: string, threadId: string): Promise<void> {
  return download(
    `/api/tasks/${id(taskId)}/conversations/${id(threadId)}/export`,
    `conversation-${threadId}.md`,
  );
}

/* ── 4. 翻译 ──────────────────────────────────────────────────────────── */

/** 前端固定 16 条一批。服务端上限 50，但批越大单次失败代价越高。 */
export const TRANSLATE_BATCH = 16;

export interface TranslateBatchResult {
  start: number;
  translations: string[];
  total: number;
  done: boolean;
  target: string;
  translation_generation?: string;
  /** 同语言短路：服务端不调模型直接返回。 */
  skipped?: boolean;
  reason?: string;
  source_language?: string;
}

/**
 * `POST /api/tasks/{id}/translate`
 *
 * `translation_generation` 是并发保护的核心：切语言要换一个新的 generation
 * （`newTranslationGeneration()`），服务端会拒绝旧 generation 的写入。
 * `begin_translation` 只有整轮的第一批为 true——它让服务端 reserve 这一代。
 */
export function translateBatch(
  taskId: string,
  payload: {
    start: number;
    count?: number;
    targetLang: string;
    generation: string;
    begin: boolean;
  },
  aiHeaders?: Record<string, string>,
): Promise<TranslateBatchResult> {
  return api<TranslateBatchResult>(`/api/tasks/${id(taskId)}/translate`, {
    method: "POST",
    body: {
      start: payload.start,
      count: payload.count ?? TRANSLATE_BATCH,
      target_lang: payload.targetLang,
      translation_generation: payload.generation,
      begin_translation: payload.begin,
    },
    ...(aiHeaders ? { headers: aiHeaders } : {}),
  });
}

/** 服务端要求 16–64 位 `[A-Za-z0-9_-]`。crypto.randomUUID 去掉连字符正好 32 位。 */
export function newTranslationGeneration(): string {
  const uuid = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  return uuid.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32).padEnd(16, "0");
}

export function setTranslationVisible(
  taskId: string,
  visible: boolean,
): Promise<{ translation_visible: boolean; updated_at: string }> {
  return api(`/api/tasks/${id(taskId)}/translation-visibility`, {
    method: "PATCH",
    body: { translation_visible: visible },
  });
}

/* ── 5. 智能分段 ──────────────────────────────────────────────────────── */

/**
 * `POST /api/tasks/{id}/paragraphs`
 * 返回的是**每段首句的 segment 下标**。没有 AI 配置时 400。
 */
export function smartParagraphs(
  taskId: string,
  aiHeaders?: Record<string, string>,
): Promise<{ paragraphs: number[]; count: number }> {
  return api(`/api/tasks/${id(taskId)}/paragraphs`, {
    method: "POST",
    ...(aiHeaders ? { headers: aiHeaders } : {}),
  });
}

/* ── 6. 导出 ──────────────────────────────────────────────────────────── */

export type ExportFormat = "txt" | "srt" | "vtt" | "md";

export const EXPORT_FORMATS: ReadonlyArray<{ format: ExportFormat; label: string; hint: string }> = [
  { format: "txt", label: "纯文本 TXT", hint: "按阅读分段，每段带时间戳" },
  { format: "srt", label: "字幕 SRT", hint: "逐句时间轴，通用字幕格式" },
  { format: "vtt", label: "字幕 VTT", hint: "网页播放器用的字幕格式" },
  { format: "md", label: "Markdown MD", hint: "AI 笔记 + 完整转录" },
];

/**
 * `GET /api/tasks/{id}/export/{fmt}`
 *
 * 必须 await：`download()` 会先把响应取回来验状态码，401/409（任务未成功）/500
 * 都会抛错。老代码在这里无条件弹绿色成功 toast（审计 I1），新版靠「这是一个
 * 会 reject 的 Promise」从类型上就杜绝了。
 */
export function downloadExport(taskId: string, format: ExportFormat): Promise<void> {
  return download(`/api/tasks/${id(taskId)}/export/${id(format)}`, `${taskId}.${format}`);
}

/**
 * `POST /api/tasks/{id}/obsidian`
 * 未配置 OBSIDIAN_VAULT_DIR 时 409；菜单项是否出现由 /api/health 决定。
 * 服务端遇到重名会写 `note 2.md`——所以连点必须挡住（走 useAsyncAction）。
 */
export function saveToObsidian(taskId: string): Promise<{ saved: boolean; note_path: string }> {
  return api(`/api/tasks/${id(taskId)}/obsidian`, { method: "POST" });
}

/* ── 7. 思维导图持久化 ────────────────────────────────────────────────── */

export interface MindmapUpdateResult extends DerivativeMeta {
  mindmap: MindmapState;
  updated_at: string;
}

/**
 * `PATCH /api/tasks/{id}/mindmap`
 * `source_signature` 与当前 summary_md 的哈希不符 → 409（笔记变了，导图改动作废）。
 * node id 必须匹配 `[A-Za-z0-9_-]{1,64}`。
 * ⚠ 老代码连拖多个节点会并发 PATCH 且共用同一个 expected_mindmap_revision，
 * 后发的必然 409（审计 A11）。实现方必须串行化。
 */
export function updateMindmap(
  taskId: string,
  payload: {
    nodes: Record<string, MindmapNode>;
    positions: Record<string, { dx: number; dy: number }>;
    sourceSignature: string;
    expectedMindmapRevision: number;
  },
): Promise<MindmapUpdateResult> {
  return api<MindmapUpdateResult>(`/api/tasks/${id(taskId)}/mindmap`, {
    method: "PATCH",
    body: {
      nodes: payload.nodes,
      positions: payload.positions,
      source_signature: payload.sourceSignature,
      expected_mindmap_revision: payload.expectedMindmapRevision,
    },
  });
}

/* ── 8. 能力探测 ──────────────────────────────────────────────────────── */

export interface HealthCapabilities {
  ffmpeg?: boolean;
  ffprobe?: boolean;
  whisper?: boolean;
  /** 决定「存入 Obsidian」这一项出不出现。未配置时服务端 409。 */
  obsidian_configured?: boolean;
}

export interface HealthSnapshot {
  ok: boolean;
  version: string;
  capabilities: HealthCapabilities;
  shared_ai?: { enabled: boolean; model: string };
}

export function fetchHealth(signal?: AbortSignal): Promise<HealthSnapshot> {
  return api<HealthSnapshot>("/api/health", {
    silent401: true,
    ...(signal ? { signal } : {}),
  });
}
