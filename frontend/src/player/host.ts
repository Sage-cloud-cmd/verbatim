/**
 * 播放器宿主接口 —— 五个平台组件与页面之间的窄接口。
 *
 * 每个平台组件只需要知道四件事：怎么宣告自己就绪、怎么上报播放位置、
 * 怎么说「我挂不上去」、怎么提示用户。它们**不**认识任务对象、不认识折叠状态、
 * 不认识 React Query、不认识 Toast 组件——那些都在 TaskPlayer 那一层。
 *
 * 这样拆的收益很具体：加第六个平台时，新组件只实现这四个回调；
 * 而 TaskPlayer 里的折叠、快捷键、深链、回落一行都不用动。
 */
import type { PlayerAdapter } from "../detail/playback";

export interface PlayerHost {
  /**
   * 播放器**真正能跳了**才调用，返回卸载函数。
   *
   * 时机很关键：注册的那一刻就是深链 `#t=` 补跳的时刻。提前注册（例如
   * `<video>` 刚插进 DOM 还没拿到元数据）会让补跳静默丢失，正是审计 K1
   * 那条缺陷的另一种长法。
   */
  register: (adapter: PlayerAdapter) => () => void;
  /** 上报播放位置（秒）。T3 的播放跟随高亮订阅它。 */
  publishPosition: (seconds: number) => void;
  /** 这个平台的页内播放挂不上（脚本被墙、嵌入页超时）：回落到原站卡片。 */
  fallback: () => void;
  /** 给用户的一句话。**不得带媒体地址**。 */
  notify: (message: string, kind?: "info" | "error") => void;
}
