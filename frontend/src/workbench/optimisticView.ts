import type { TaskSummary } from "../api/tasks.ts";

export function isSubmittingTask(task: TaskSummary): boolean {
  return task.id.startsWith("local-submit:");
}

/** 服务端轮询不应复活待撤销的行，也不应抹掉尚未获得响应的提交。 */
export function workbenchView(
  tasks: TaskSummary[] | undefined,
  hiddenIds: ReadonlySet<string>,
  submitting: TaskSummary | null,
): TaskSummary[] | undefined {
  if (!tasks && !submitting) return undefined;
  const visible = (tasks ?? []).filter((task) => !hiddenIds.has(task.id));
  return submitting ? [submitting, ...visible] : visible;
}
