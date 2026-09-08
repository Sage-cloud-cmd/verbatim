/**
 * 详情页的浏览器偏好存储。
 *
 * 新旧详情页在同一个域名下共享 localStorage，所以**键名与分区规则必须逐字沿用**
 * （老实现见 static/detail.js（已删除）的 preferenceKey / readPreference / writePreference）。
 * 键不一样就会出现「在旧页面收起了播放器，新页面照样展开」——用户会认为开关坏了。
 *
 * 一共 11 个键，分三类：
 *
 *   A. 按账号分区（后缀 `:user:{userId}`，拿不到 /api/me 时退化为 `:task:{taskId}`）
 *      vt-translate-lang    翻译目标语言      默认 'zh'
 *      vt-detail-focus      专注模式          默认 '0'
 *      vt-player-collapsed  播放器折叠        默认 '0'
 *      vt-detail-left-pane  左栏宽度百分比    默认 '50'
 *      vt-player-height     画面高度百分比    默认 '42'   ← 新页面独有
 *      vt-playback-rate     播放倍速          默认 '1'    ← 新页面独有
 *      vt-transcript-follow 跟随播放滚动开关  默认 '1'    ← 新页面独有
 *
 *   B. 按任务分区（后缀 `:{taskId}`）
 *      vt-player-time       上次听到第几秒（见 player/resume.ts）
 *
 *   C. 全局，不分区（历史如此，不要「顺手统一」）
 *      vt-xiaoe-silent-refresh  小鹅通静默恢复偏好（设备级习惯，与账号无关）
 *      vt-appearance            外观材质，由老页面的 appearance.js 读写
 *      vt-theme                 主题三态，= design/theme.ts 的 THEME_STORAGE_KEY
 *
 * A 类前四个键与旧详情页**逐字共享**。`vt-player-height` / `vt-playback-rate` /
 * `vt-transcript-follow` 是新页面独有的（旧页面没有对应能力），所以它们不需要、
 * 也没有可对齐的旧键；但分区规则必须照旧——不分区就会跨账号继承别人的版面习惯。
 *
 * B 类只有一个键，它**按任务分**而不是按账号分：「上次听到哪儿」是这一条内容
 * 的属性，不是这个人的习惯。同一台电脑上换个账号看不到别人的任务 id，
 * 所以按任务分区在隐私上与按账号分区等价（理由同下一段）。
 *
 * 退化到 `task:{taskId}` 是**安全的**：任务 id 是账主私有的，一个浏览器账号
 * 拿不到另一个账号的任务 id，因此不会跨账号继承。
 *
 * ⚠ discardLegacyPreferences() 是安全相关行为，不是清理垃圾。见该函数的说明。
 */

/** 按账号分区的 7 个键。 */
export const PARTITIONED_KEYS = {
  translateLang: "vt-translate-lang",
  focusMode: "vt-detail-focus",
  playerCollapsed: "vt-player-collapsed",
  leftPaneSize: "vt-detail-left-pane",
  playerHeight: "vt-player-height",
  playbackRate: "vt-playback-rate",
  followPlayback: "vt-transcript-follow",
} as const;

/**
 * 按**任务**分区的键。后缀是任务 id 本身（`vt-player-time:{taskId}`），
 * 不带 `user:` / `task:` 前缀——它记的是这一条内容听到哪儿了，与谁在听无关。
 */
export const TASK_KEYS = {
  playerTime: "vt-player-time",
} as const;

/** 全局、不分区的 3 个键。新页面只读不改 appearance / theme 由各自模块负责。 */
export const GLOBAL_KEYS = {
  xiaoeSilentRefresh: "vt-xiaoe-silent-refresh",
  appearance: "vt-appearance",
  theme: "vt-theme",
} as const;

export type PreferenceBase = (typeof PARTITIONED_KEYS)[keyof typeof PARTITIONED_KEYS];
export type TaskPreferenceBase = (typeof TASK_KEYS)[keyof typeof TASK_KEYS];

/** 默认值集中在一处，免得四个调用点各写各的。 */
export const PREFERENCE_DEFAULTS: Record<PreferenceBase, string> = {
  [PARTITIONED_KEYS.translateLang]: "zh",
  [PARTITIONED_KEYS.focusMode]: "0",
  [PARTITIONED_KEYS.playerCollapsed]: "0",
  // 与 Workspace.tsx 的 PANE_DEFAULT 必须一致。
  [PARTITIONED_KEYS.leftPaneSize]: "50",
  // 与 player/seam.ts 的 SEAM_DEFAULT 必须一致。
  [PARTITIONED_KEYS.playerHeight]: "42",
  // 与 player/rate.ts 的 DEFAULT_RATE 必须一致。
  [PARTITIONED_KEYS.playbackRate]: "1",
  // 跟随默认开着：不开的话「边听边读」这条主线第一次进来就是断的。
  [PARTITIONED_KEYS.followPlayback]: "1",
};

/**
 * 0.15.4 及更早版本把其中 4 个偏好写成**浏览器全局**的无后缀键。
 *
 * 删掉它们不是为了整洁，而是防止跨账号继承：同一台电脑上 A 登出、B 登入后，
 * 那几个全局键仍然带着 A 的翻译语言、专注模式和分栏宽度，会被 B 当成自己的偏好
 * 读出来——偏好本身泄露了「上一个用户是怎么用这个页面的」。
 *
 * 所以：只删这几个分区键的**无后缀**形式（新增的 vt-player-height 一起走这条
 * 规则：它历史上没有全局形式，多删一个不存在的键是无害的，而漏掉它会在将来
 * 有人手写这个键时留下同样的继承缺口）；vt-theme / vt-appearance /
 * vt-xiaoe-silent-refresh 是设计上就全局的设备级偏好，不在此列，删了会把
 * 用户手动选的主题打回「跟随系统」。
 */
export function discardLegacyPreferences(): void {
  try {
    for (const base of Object.values(PARTITIONED_KEYS)) {
      window.localStorage.removeItem(base);
    }
    // 按任务分区的键同理：无后缀形式一旦有人手写，就会被所有任务共用，
    // 于是 A 的播放进度会跳到 B 的页面上。
    for (const base of Object.values(TASK_KEYS)) {
      window.localStorage.removeItem(base);
    }
  } catch {
    /* 隐私模式 / 禁用站点数据：本来就没有可继承的旧键 */
  }
}

/** 偏好作用域。`null` 表示还不知道当前是谁，此时不允许读写分区键。 */
export type PreferenceScope = string | null;

export function scopeFor(userId: string | null | undefined, taskId: string): PreferenceScope {
  if (userId) return `user:${userId}`;
  return `task:${taskId || "unknown"}`;
}

export function preferenceKey(base: PreferenceBase, scope: PreferenceScope): string | null {
  return scope ? `${base}:${scope}` : null;
}

export function readPreference(base: PreferenceBase, scope: PreferenceScope): string {
  const key = preferenceKey(base, scope);
  const fallback = PREFERENCE_DEFAULTS[base];
  if (!key) return fallback;
  try {
    const value = window.localStorage.getItem(key);
    return value == null ? fallback : value;
  } catch {
    return fallback;
  }
}

export function writePreference(
  base: PreferenceBase,
  scope: PreferenceScope,
  value: string,
): void {
  const key = preferenceKey(base, scope);
  if (!key) return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* 隐私模式下只在本次会话生效 */
  }
}

/* ── 按任务分区的键 ─────────────────────────────────────────────────── */

export function taskPreferenceKey(base: TaskPreferenceBase, taskId: string): string | null {
  const id = String(taskId || "").trim();
  return id ? `${base}:${id}` : null;
}

export function readTaskPreference(base: TaskPreferenceBase, taskId: string): string {
  const key = taskPreferenceKey(base, taskId);
  if (!key) return "";
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function writeTaskPreference(
  base: TaskPreferenceBase,
  taskId: string,
  value: string,
): void {
  const key = taskPreferenceKey(base, taskId);
  if (!key) return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* 隐私模式下只在本次会话里生效 */
  }
}

/** 全局键的读写。小鹅通静默恢复（T2）与外观（老页面）走这一对。 */
export function readGlobalPreference(key: string, fallback = ""): string {
  try {
    const value = window.localStorage.getItem(key);
    return value == null ? fallback : value;
  } catch {
    return fallback;
  }
}

export function writeGlobalPreference(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* 同上 */
  }
}
