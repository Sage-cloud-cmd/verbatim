/** 任务相关的后端契约。字段名与 `GET /api/tasks?view=list` 的返回一一对应。 */
// 带 .ts 后缀（tsconfig 开了 allowImportingTsExtensions）：dialogs/recordState.ts
// 从这里取 MAX_MEDIA_SECONDS，而那个模块要能被 `node --test` 直接跑起来，
// Node 的 ESM 解析不替你补后缀。
import { api, ApiError } from "./client.ts";

export type TaskStatus = "pending" | "processing" | "success" | "failed";

/** 后端 `classify_platform_url` 与各导入接口会产生的来源类型。 */
export type SourceType =
  | "upload"
  | "bilibili"
  | "youtube"
  | "douyin"
  | "xiaoe"
  | "recording"
  | "demo";

export interface TaskSummary {
  id: string;
  title: string;
  asr_engine?: string;
  asr_model?: string;
  asr_fallbacks?: { slot?: string; provider: string; kind: string }[];
  subtitle_origin?: string;
  source_type: SourceType | string;
  status: TaskStatus;
  progress: number | null;
  stage: string | null;
  error: string | null;
  duration: number | null;
  language: string | null;
  title_revision: number;
  title_user_edited: boolean;
  content_revision: number;
  imported_transcript: boolean;
  created_at: string | null;
  updated_at: string | null;
  completed_at: string | null;
  queued_at: string | null;
  started_at: string | null;
  attempts: number;
  queue_position: number | null;
  queue_eta_seconds: number | null;
  queue_duration_known: boolean | null;
  queue_stage: string;
  /** 服务端算出的「这条现在能不能重试」。前端不再自己推断，见 domain/task_retry.py。 */
  retryable: boolean;
  retry_block_reason: string | null;
}

export const ACTIVE_STATUSES: ReadonlySet<TaskStatus> = new Set<TaskStatus>([
  "pending",
  "processing",
]);

export function isActive(task: TaskSummary): boolean {
  return ACTIVE_STATUSES.has(task.status);
}

export function listTasks(signal?: AbortSignal): Promise<TaskSummary[]> {
  return api<TaskSummary[]>("/api/tasks?view=list", {
    silent401: true,
    ...(signal ? { signal } : {}),
  });
}

export interface CapacitySnapshot {
  active_mine: number;
  per_user_limit: number;
  active_total: number;
  queue_limit: number;
  /**
   * 磁盘水位这一道闸还放不放行。后端刻意只回布尔值——剩余字节数、分区名和
   * 数据目录路径都是服务器内部信息。可选是为了兼容还没升级的服务端：
   * 缺字段时不当成磁盘满（见 workbench/capacity.ts）。
   */
  disk_ok?: boolean;
  /**
   * 服务端真实的媒体上限。可选同样是为了兼容旧服务端——缺字段时回落到
   * MAX_MEDIA_SECONDS / MAX_UPLOAD_BYTES 这两个常量。
   * 写死在前端会漂：改了 .env 之后页面还说「≤ 60 分钟」而接口已经收 3 小时。
   */
  max_media_seconds?: number;
  max_media_bytes?: number;
  accepting: boolean;
}

export function fetchCapacity(signal?: AbortSignal): Promise<CapacitySnapshot> {
  return api<CapacitySnapshot>("/api/capacity", {
    silent401: true,
    ...(signal ? { signal } : {}),
  });
}

export interface UrlTaskResult extends Partial<TaskSummary> {
  id: string;
  duplicate?: boolean;
  message?: string;
}

/**
 * 「这条已经有任务了」的统一说法。
 *
 * 之前三处各写各的：链接提交说「已直接复用」（后端 message 原文）、
 * 粘贴字幕说「已为你打开原任务」，而两处的实际行为其实一模一样——
 * 都不新建任务，都把原任务指给你。同一件事有三种说法，用户只能挨个试
 * 才知道是不是同一回事。后端那句照旧可以更具体（它知道是 B 站还是导入），
 * 所以这里只做兜底与动作按钮的文案基准。
 */
export const DUPLICATE_TASK_TITLE = "这个视频已有任务";
export const DUPLICATE_TASK_ACTION = "打开原任务";

export function submitUrl(url: string, language = "auto"): Promise<UrlTaskResult> {
  return api<UrlTaskResult>("/api/tasks/url", { method: "POST", body: { url, language } });
}

/* ── 粘贴字幕导入 ─────────────────────────────────────────────────────── */

/** 与 `api/schemas.py` 的 `TranscriptImportInput` 逐字段对应。 */
export interface TranscriptSegmentInput {
  start: number;
  end: number;
  text: string;
}

export interface TranscriptImportInput {
  /** 原视频链接。留空时后端把来源记成「(导入的字幕)」。 */
  url?: string | undefined;
  title?: string | undefined;
  /** 带时间戳的纯文本。后端只认 `0:00 文字` / `[00:00]` / `1:02:03` 这几种写法。 */
  text?: string | undefined;
  /** 结构化字幕。**给了它就不会再看 text**（后端 `if payload.segments:` 优先）。 */
  segments?: TranscriptSegmentInput[] | undefined;
}

export interface TranscriptImportResult {
  id: string;
  title: string;
  /** 实际入库的句数。 */
  segments: number;
  stage?: string;
  status?: string;
  /** 200 + true = 这个链接已经导入过，后端返回的是原任务。 */
  duplicate?: boolean;
  message?: string;
}

/**
 * 导入字幕。
 *
 * 两条容易踩的边界：
 *   1. schema 是 `extra="forbid"`，多送一个字段就是 422 —— 所以这里**只**在
 *      有值时把 url / title / text / segments 放进去，绝不整个 spread 表单状态。
 *   2. 重复导入走的是 **200 + duplicate:true**，不是错误。处理方式与
 *      `submitUrl` 的 duplicate 分支保持一致：提示 + 给一条通往原任务的路。
 */
export function importTranscript(input: TranscriptImportInput): Promise<TranscriptImportResult> {
  const body: Record<string, unknown> = { language: "auto" };
  const url = input.url?.trim();
  const title = input.title?.trim();
  if (url) body["url"] = url;
  if (title) body["title"] = title;
  if (input.segments && input.segments.length > 0) body["segments"] = input.segments;
  else if (input.text) body["text"] = input.text;
  return api<TranscriptImportResult>("/api/tasks/transcript-import", { method: "POST", body });
}

export function retryTask(taskId: string): Promise<TaskSummary> {
  return api<TaskSummary>(`/api/tasks/${encodeURIComponent(taskId)}/retry`, { method: "POST" });
}

export function deleteTask(taskId: string): Promise<void> {
  return api<void>(`/api/tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" });
}

/**
 * 页面正在卸载时把一条还没发出去的删除送走。
 *
 * 「删除 → 5 秒内可撤销」把真正的 DELETE 推迟到撤销窗口结束（见
 * workbench/deleteQueue.ts）。窗口没走完用户就关标签页 / 点了外链的话，
 * 普通的 `fetch` 会随文档一起被浏览器取消：屏幕上那一行已经消失、
 * 用户也确认过了，回来却还在——这比慢一点更难解释。
 *
 * `keepalive: true` 让请求脱离文档生命周期继续发出（规范给了 64 KiB 的
 * 配额，一个空 body 的 DELETE 远在其下）。不用 `sendBeacon`：它只能发
 * POST，而删除必须是 DELETE。返回值没人接得住（页面已经走了），所以
 * 这里吞掉异常，不让它变成卸载期的 unhandled rejection。
 */
export function deleteTaskBeacon(taskId: string): void {
  try {
    void fetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: "DELETE",
      credentials: "same-origin",
      keepalive: true,
    }).catch(() => {
      /* 页面正在卸载，没有人能看到这个错误 */
    });
  } catch {
    /* 老浏览器不认 keepalive 时直接放弃，不影响卸载 */
  }
}

/* ── 运行状态：转录服务到底在不在跑 ──────────────────────────────────────
   工作台过去只看得见「排队中」，看不见「没有 worker 在跑，所以谁都不会
   被领走」。`/api/health` 的 `gates` 就是服务端自己列出来的「缺哪几件」，
   文案直接可读（见 api/routes/system.py）。

   这里只取工作台用得上的两支（ok / gates），刻意不复用详情页那份
   `HealthSnapshot`：那一份是为「存入 Obsidian 这一项出不出现」取的
   capabilities，两边关心的字段没有交集，合成一个大接口只会让任何一边
   加字段时都要动另一边。 */

export interface HealthGates {
  /** 依赖、存储、worker 三项全绿才是 true。 */
  ok: boolean;
  /** 每一条都是给人看的整句话，直接展示，不要在前端重写。 */
  gates: string[];
}

export function fetchHealthGates(signal?: AbortSignal): Promise<HealthGates> {
  return api<HealthGates>("/api/health", {
    silent401: true,
    ...(signal ? { signal } : {}),
  });
}

export interface RenameResult {
  id: string;
  title: string;
  title_revision: number;
  updated_at: string;
}

/** 改名带乐观锁：并发编辑时后端返回 409，而不是静默覆盖别人的修改。 */
export function renameTask(
  taskId: string,
  title: string,
  expectedRevision: number,
): Promise<RenameResult> {
  return api<RenameResult>(`/api/tasks/${encodeURIComponent(taskId)}`, {
    method: "PATCH",
    body: { title, expected_title_revision: expectedRevision },
  });
}

export interface SearchHit {
  start: number;
  text: string;
}

export interface SearchResult {
  task_id: string;
  title: string;
  source_type: string;
  title_match: boolean;
  hits: SearchHit[];
}

export function searchTranscripts(query: string, signal?: AbortSignal): Promise<{
  query: string;
  results: SearchResult[];
}> {
  return api(`/api/search?q=${encodeURIComponent(query)}`, {
    silent401: true,
    ...(signal ? { signal } : {}),
  });
}

/* ── 上传 ─────────────────────────────────────────────────────────────────
   必须用 XMLHttpRequest：fetch 在浏览器里拿不到上传进度（`ReadableStream`
   上行支持面太窄）。老代码同样用 XHR，但**没有暴露 abort**，用户传到一半
   想撤销只能刷新页面。这里把 abort 交出去，并让 Promise 明确以取消结束。 */

export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024 * 1024; // 4 GiB，与后端 MAX_MEDIA_BYTES 一致
// 兜底值：capacity 还没回来、或服务端版本旧没有这两个字段时用。
// 真实上限以 /api/capacity 的 max_media_seconds / max_media_bytes 为准。
export const MAX_MEDIA_SECONDS = 3600;

export class UploadCancelled extends Error {
  constructor() {
    super("已取消上传");
    this.name = "UploadCancelled";
  }
}

export interface UploadHandle {
  promise: Promise<TaskSummary>;
  cancel: () => void;
}

export function uploadFile(
  file: File,
  onProgress: (loadedRatio: number) => void,
  language = "auto",
): UploadHandle {
  const request = new XMLHttpRequest();
  let cancelled = false;

  const promise = new Promise<TaskSummary>((resolve, reject) => {
    request.open("POST", "/api/tasks/upload", true);
    request.withCredentials = true;
    // 文件名走 header 而不是 multipart：后端是流式写盘，不做表单解析。
    request.setRequestHeader("X-Filename", encodeURIComponent(file.name));
    request.setRequestHeader("X-Language", language);
    request.setRequestHeader("Content-Type", file.type || "application/octet-stream");

    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    };
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        try {
          resolve(JSON.parse(request.responseText) as TaskSummary);
        } catch {
          reject(new ApiError(request.status, "服务端返回了无法解析的内容"));
        }
        return;
      }
      if (request.status === 401) {
        window.location.assign("/login");
        reject(new ApiError(401, "需要登录"));
        return;
      }
      let detail = `上传失败（${request.status}）`;
      try {
        const parsed: unknown = JSON.parse(request.responseText);
        if (parsed && typeof parsed === "object" && "detail" in parsed) {
          const value = (parsed as { detail: unknown }).detail;
          if (typeof value === "string" && value) detail = value;
        }
      } catch {
        /* 保持默认文案 */
      }
      reject(new ApiError(request.status, detail));
    };
    request.onerror = () => reject(new ApiError(0, "网络中断，上传未完成"));
    request.onabort = () => reject(new UploadCancelled());
    request.send(file);
  });

  return {
    promise,
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      request.abort();
    },
  };
}
