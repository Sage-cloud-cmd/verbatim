/**
 * 小鹅通画面状态条。
 *
 * 只讲三件事（沿用老实现 renderXiaoeBar 的取舍，它选得对）：
 *   画面还能用多久 · 失效了怎么恢复 · 恢复时要不要打开课程页。
 *
 * 一句话都不提那条临时地址本身。
 */
import { Button } from "../components/Button";
import { xiaoeExpiryLabel, type XiaoePlayback } from "./useXiaoePlayback";
import styles from "./player.module.css";

export function XiaoeBar({ playback }: { playback: XiaoePlayback }) {
  const { videoUrl, expiresAt, refreshing, silent, setSilent, requestRefresh } = playback;
  const live = Boolean(videoUrl);
  const state = refreshing ? "refreshing" : live ? "live" : "expired";

  const status = refreshing
    ? silent
      ? "正在后台读取新的画面地址…"
      : "已打开课程页读取新的画面地址…"
    : live
      ? expiresAt
        ? `视频画面有效期至 ${xiaoeExpiryLabel(expiresAt)}，过期后可一键恢复。`
        : "视频画面来自浏览器会话，过期后可一键恢复。"
      : "视频画面已过期，当前只播放已保存的音频。转录、AI 笔记和章节不受影响。";

  return (
    <div className={styles.xiaoeBar} data-state={state}>
      <p className={styles.xiaoeStatus} role="status">
        {status}
      </p>
      <div className={styles.xiaoeActions}>
        <label className={styles.xiaoeToggle}>
          <input
            type="checkbox"
            className={styles.checkbox}
            checked={silent}
            onChange={(event) => setSilent(event.currentTarget.checked)}
          />
          静默恢复
        </label>
        <Button size="sm" loading={refreshing} loadingLabel="恢复中…" onClick={requestRefresh}>
          {live ? "刷新画面" : "恢复视频画面"}
        </Button>
      </div>
    </div>
  );
}
