/**
 * 详情页的浏览器偏好存储。
 *
 * 新旧详情页在同一个域名下共享 localStorage，所以**键名与分区规则必须逐字沿用**
 * （老实现见 static/detail.js 的 preferenceKey / readPreference / writePreference）。
 * 键不一样就会出现「在旧页面收起了播放器，新页面照样展开」——用户会认为开关坏了。
 *
 * 一共 7 个键，分两类：
 *
 *   A. 按账号分区（后缀 `:user:{userId}`，拿不到 /api/me 时退化为 `:task:{taskId}`）
 *      vt-translate-lang    翻译目标语言      默认 'zh'
 *      vt-detail-focus      专注模式          默认 '0'
 *      vt-player-collapsed  播放器折叠        默认 '0'
 *      vt-detail-left-pane  左栏宽度百分比    默认 '43'
 *
 *   B. 全局，不分区（历史如此，不要「顺手统一」）
 *      vt-xiaoe-silent-refresh  小鹅通静默恢复偏好（设备级习惯，与账号无关）
 *      vt-appearance            外观材质，由老页面的 appearance.js 读写
 *      vt-theme                 主题三态，= design/theme.ts 的 THEME_STORAGE_KEY
 *
 * 退化到 `task:{taskId}` 是**安全的**：任务 id 是账主私有的，一个浏览器账号
 * 拿不到另一个账号的任务 id，因此不会跨账号继承。
 *
 * ⚠ discardLegacyPreferences() 是安全相关行为，不是清理垃圾。见该函数的说明。
 */

/** 按账号分区的 4 个键。 */
export const PARTITIONED_KEYS = {
  translateLang: "vt-translate-lang",
  focusMode: "vt-detail-focus",
  playerCollapsed: "vt-player-collapsed",
  leftPaneSize: "vt-detail-left-pane",
} as const;

/** 全局、不分区的 3 个键。新页面只读不改 appearance / theme 由各自模块负责。 */
export const GLOBAL_KEYS = {
  xiaoeSilentRefresh: "vt-xiaoe-silent-refresh",
  appearance: "vt-appearance",
  theme: "vt-theme",
} as const;

export type PreferenceBase = (typeof PARTITIONED_KEYS)[keyof typeof PARTITIONED_KEYS];

/** 默认值集中在一处，免得四个调用点各写各的。 */
export const PREFERENCE_DEFAULTS: Record<PreferenceBase, string> = {
  [PARTITIONED_KEYS.translateLang]: "zh",
  [PARTITIONED_KEYS.focusMode]: "0",
  [PARTITIONED_KEYS.playerCollapsed]: "0",
  [PARTITIONED_KEYS.leftPaneSize]: "43",
};

/**
 * 0.15.4 及更早版本把这 4 个偏好写成**浏览器全局**的无后缀键。
 *
 * 删掉它们不是为了整洁，而是防止跨账号继承：同一台电脑上 A 登出、B 登入后，
 * 那几个全局键仍然带着 A 的翻译语言、专注模式和分栏宽度，会被 B 当成自己的偏好
 * 读出来——偏好本身泄露了「上一个用户是怎么用这个页面的」。
 *
 * 所以：只删这 4 个分区键的**无后缀**形式；vt-theme / vt-appearance /
 * vt-xiaoe-silent-refresh 是设计上就全局的设备级偏好，不在此列，删了会把
 * 用户手动选的主题打回「跟随系统」。
 */
export function discardLegacyPreferences(): void {
  try {
    for (const base of Object.values(PARTITIONED_KEYS)) {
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
