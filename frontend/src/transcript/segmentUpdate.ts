/**
 * 片段编辑的**级联失效**回写。
 *
 * `PATCH /api/tasks/{id}/segments/{index}` 不是「改一句话」，它是一次内容版本
 * 跃迁：服务端会把 `paragraphs` / `summary_md` / `chapters` / `mindmap` 全部
 * 清空，把该 index 的译文置空，并把 `content_revision` 推到下一版。响应一次性
 * 带回 10 个业务字段 + 4 个派生元数据。
 *
 * 少接一个字段的后果分两级：
 *   · 少接 `summary_md`/`chapters`/`mindmap` → 页面上残留一份已经作废的笔记，
 *     用户拿它当真；
 *   · **少接 `content_revision` → 下一次任何写操作都会带着旧锁值发出去，
 *     服务端必然 409。**用户看到的是「保存成功，再保存就失败了」。
 *
 * 所以这里刻意写成一个**纯函数**：输入当前任务 + 服务端响应，输出要合并进
 * 本地缓存的补丁。它可以被单测直接钉住，不必先跑起一个浏览器。
 */
import type { Segment, SegmentUpdateResult, TaskDetail } from "../api/detail";

/**
 * 把一次片段编辑的结果摊平成 `patchTask()` 能直接吃的补丁。
 *
 * @param segments 编辑前的片段数组（只读，不会被就地修改）
 * @param index    被编辑的片段下标
 * @param result   服务端响应
 */
export function segmentUpdatePatch(
  segments: readonly Segment[],
  index: number,
  result: SegmentUpdateResult,
): Partial<TaskDetail> {
  const next = segments.slice();
  if (index >= 0 && index < next.length) next[index] = result.segment;

  return {
    segments: next,

    // 译文：整条 translations 被服务端重排过（该 index 置空），不能只改一格。
    translations: result.translations ?? [],
    translation_lang: result.translation_lang ?? null,
    translation_generation: result.translation_generation ?? null,
    translation_visible: Boolean(result.translation_visible),

    // 派生内容：全部作废。传空值不是「没拿到」，是服务端明确说「这些没了」。
    paragraphs: result.paragraphs ?? [],
    summary_md: result.summary_md ?? "",
    chapters: result.chapters ?? [],
    mindmap: result.mindmap ?? {},

    updated_at: result.updated_at,

    // ── 4 个派生元数据。漏一个就等着 409。 ──────────────────────────────
    content_revision: result.content_revision,
    mindmap_revision: result.mindmap_revision,
    mindmap_source_signature: result.mindmap_source_signature,
    summary_mode: result.summary_mode,
  };
}

/**
 * 保存后该给用户看什么。级联失效是**用户没有要求过的副作用**，不说清楚，
 * 他下一次打开笔记会以为是别的 bug。只列真的被清掉的那几样。
 */
export function describeCascade(result: SegmentUpdateResult): string {
  const lost: string[] = [];
  if (!result.summary_md) lost.push("AI 笔记");
  if (!result.chapters?.length) lost.push("章节");
  if (!result.paragraphs?.length) lost.push("智能分段");
  if (!result.translations?.some(Boolean)) lost.push("译文");
  if (!lost.length) return "转录内容已更新";
  return `依赖这段文字的${lost.join("、")}已失效，需要重新生成`;
}

/**
 * 保存片段时撞上「别处已经改过这条任务」（HTTP 409）。
 *
 * 服务端的原话是「字幕已在其他页面修改，本次编辑未覆盖新版本；请刷新后重试」。
 * 实测（审计 AD）用户照做也没用：**再点一次保存还是 409**——因为本地缓存里的
 * `content_revision` 从来没被更新过，除非真的整页刷新，而刷新会把他正在写的
 * 那句话一起丢掉。于是这条提示是一个死胡同：唯一的出路会毁掉自己的输入。
 *
 * 新的处理：面板层收到 409 就**自己重拉一次任务详情**写回 revision，然后抛出
 * 这个错误。编辑器据此在框旁边说一句「这句在别处改过，已载入新版本」，
 * 草稿原样留着，旁边给一颗「用我的内容再试」——按下去就是带着新 revision
 * 的第二次保存，成功率是 100%（除非又有人在这两秒里改了第三次）。
 */
export class SegmentConflictError extends Error {
  constructor(message = "这句在别处改过，已载入新版本") {
    super(message);
    this.name = "SegmentConflictError";
  }
}

export function isSegmentConflict(error: unknown): boolean {
  return error instanceof SegmentConflictError;
}
