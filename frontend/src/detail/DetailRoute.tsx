import { useParams } from "react-router";

import { DetailPage } from "./DetailPage";

/**
 * 以任务编号为 key 挂载详情页：从一条任务切到另一条时整页重建，
 * 播放器、转录滚动、右栏标签、深链时间点都不会带着上一条的状态。
 */
export function DetailRoute() {
  const { taskId = "" } = useParams();
  return <DetailPage key={taskId} taskId={taskId} />;
}
