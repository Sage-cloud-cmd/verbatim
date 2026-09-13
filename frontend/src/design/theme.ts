/**
 * 主题三态：亮 / 暗 / 跟随系统。
 *
 * 只做一件事：把用户偏好写到 `<html data-theme>` 上并持久化。
 * 颜色本身全部在 tokens.css 里，「跟随系统」靠 CSS 媒体查询实现，
 * 因此 JS 没跑起来（或 localStorage 不可用）时页面依然是正确的系统配色，
 * 不会闪一下白底。
 */
import { useCallback, useEffect, useState } from "react";

export type ThemePreference = "light" | "dark" | "system";

export const THEME_STORAGE_KEY = "vt-theme";

const VALID: readonly ThemePreference[] = ["light", "dark", "system"];

function isPreference(value: unknown): value is ThemePreference {
  return typeof value === "string" && (VALID as readonly string[]).includes(value);
}

/** 读取已保存的偏好。localStorage 在隐私模式 / 禁用站点数据时会直接抛错。 */
export function readThemePreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isPreference(stored) ? stored : "system";
  } catch {
    return "system";
  }
}

/**
 * 切换期间挂在 `<html>` 上的标记。global.css 靠它把**所有**过渡整块关掉。
 *
 * 为什么必须有：全站到处是 `transition: background-color …, transform …` 这类
 * 只列了一部分属性的过渡（.backLink / .iconButton / .avatar / .filter 都是）。
 * 手动切主题时 `color` 没在列表里就**瞬间**翻面，而 `background-color` 还在
 * 220ms 的过渡里往对面爬 —— 中间那几十毫秒里前景已经是新主题的墨、背景还是
 * 旧主题的奶油，实测切换后 +2ms 的一帧对比度掉到 1.0（字与底同色，字消失了）。
 *
 * 修法刻意选**全局**而不是去补每一处 transition 列表：补列表要求以后每一条新
 * 写的 transition 都记得带上 color，那是一条靠自觉维持的规则，迟早会漏。
 * 主题切换是一次**离散**的换装，本来就不该有过渡；把过渡关掉，两个主题之间
 * 就没有任何中间态可言，对比度也就不可能在中途塌下去。
 */
export const THEME_SWITCHING_ATTR = "data-theme-switching";

function suppressTransitions(): void {
  const root = document.documentElement;
  root.setAttribute(THEME_SWITCHING_ATTR, "");
  // 两帧：第一帧让新颜色带着「禁止过渡」被算进样式并画出来，
  // 第二帧之后再放开，此时已经没有任何属性处在「旧值 → 新值」的路上。
  requestAnimationFrame(() => {
    requestAnimationFrame(() => root.removeAttribute(THEME_SWITCHING_ATTR));
  });
}

/** 把偏好落到 DOM。"system" 必须移除属性，让媒体查询重新接管。 */
export function applyThemePreference(preference: ThemePreference): void {
  const root = document.documentElement;
  suppressTransitions();
  if (preference === "system") {
    root.removeAttribute("data-theme");
  } else {
    root.setAttribute("data-theme", preference);
  }
}

/** 当前实际生效的外观（把 "system" 解析成具体值），用于展示与截图。 */
export function resolveTheme(preference: ThemePreference): "light" | "dark" {
  if (preference !== "system") return preference;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function useTheme() {
  const [preference, setPreferenceState] = useState<ThemePreference>(() =>
    typeof window === "undefined" ? "system" : readThemePreference(),
  );
  const [resolved, setResolved] = useState<"light" | "dark">(() =>
    typeof window === "undefined" ? "light" : resolveTheme(readThemePreference()),
  );

  useEffect(() => {
    applyThemePreference(preference);
    setResolved(resolveTheme(preference));
    if (preference !== "system") return;
    // 跟随系统时，系统切换要实时跟上。
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setResolved(query.matches ? "dark" : "light");
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [preference]);

  const setPreference = useCallback((next: ThemePreference) => {
    setPreferenceState(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      /* 存不下就只在本次会话生效，不影响渲染。 */
    }
  }, []);

  return { preference, resolved, setPreference };
}
