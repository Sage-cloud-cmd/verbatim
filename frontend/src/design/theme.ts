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

/** 把偏好落到 DOM。"system" 必须移除属性，让媒体查询重新接管。 */
export function applyThemePreference(preference: ThemePreference): void {
  const root = document.documentElement;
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
