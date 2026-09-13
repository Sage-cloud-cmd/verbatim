/**
 * 「现在还能不能收新任务」的唯一判定。
 *
 * 后端的 `ensure_intake_capacity` 是**三道闸**（全局队列 / 每人配额 / 磁盘水位），
 * 而且它在**提交和重试两条路径上都会先跑一遍**。真实浏览器验证时踩到过：
 * 容量满的时候点失败行的「重试」，后端回 429，用户只看到一条红色 toast——
 * 这仍然是「按钮能点但必然失败」。所以提交按钮和重试按钮共用这一个判定，
 * 满了就都是禁用态，并且把原因写成可见文字。
 *
 * 三道闸现在**一道不缺**：磁盘水位过去前端拿不到，磁盘满只能靠提交后的 507
 * 报错，于是「队列满」和「磁盘满」两种「提交不了」表现完全不一致。
 * 后端 `/api/capacity` 补了 `disk_ok` 之后，这里把它并进同一个判定。
 * 后端只回布尔值，不回剩余容量、分区或路径，所以文案也只说「服务器磁盘空间不足」。
 *
 * 判定顺序与后端 `ensure_intake_capacity` 一致：全局队列 → 每人配额 → 磁盘。
 * 两边同时踩线时，用户看到的原因和真正会被拒绝的原因是同一条。
 */
import type { CapacitySnapshot } from "../api/tasks";

export function intakeBlockReason(capacity: CapacitySnapshot | undefined): string | null {
  if (!capacity) return null;
  if (capacity.active_total >= capacity.queue_limit) {
    return `转录队列已满（${capacity.queue_limit} 个进行中），请稍后再试`;
  }
  if (capacity.active_mine >= capacity.per_user_limit) {
    return `你已有 ${capacity.active_mine} 个任务在排队或转录中（每人最多 ${capacity.per_user_limit} 个），等一个完成后再提交`;
  }
  // 老服务端可能还没有这个字段：只有明确回了 false 才当成磁盘满，缺字段不误伤。
  if (capacity.disk_ok === false) {
    return "服务器磁盘空间不足，暂时不能收新任务，请联系站长清理后再试";
  }
  return null;
}
