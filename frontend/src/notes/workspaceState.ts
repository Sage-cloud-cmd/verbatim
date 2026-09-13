import { scopeFor } from "../detail/preferences.ts";
export const NO_AI_NOTICE = "尚未配置 AI：笔记与导图使用本地提纲，问答使用转录检索。";
export type RightTab = "notes" | "ask" | "mindmap";
export function readRightTab(value: string | null): RightTab {
  return value === "ask" || value === "mindmap" ? value : "notes";
}
export function rightTabKey(userId: string | undefined, taskId: string): string {
  return `vt-detail-right-tab:${scopeFor(userId, taskId)}`;
}
