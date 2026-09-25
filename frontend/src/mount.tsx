import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import "./design/global.css";
import { applyThemePreference, readThemePreference } from "./design/theme";
import { AppProviders } from "./app/AppProviders";

/**
 * 挂载逻辑：找到 #root，套上运行时底座，渲染内容。
 * 正式站点只有一个入口（main.tsx 挂路由）；开发用的组件预览页 kitchen 也走这里。
 */
export function mount(content: ReactNode): void {
  // 主题偏好在挂载前就落到 <html data-theme> 上，而不是等某个顶栏的 useTheme 生效：
  // /login 与 /admin 没有顶栏，也得跟用户选的主题走；顺带省掉一次首帧闪色。
  applyThemePreference(readThemePreference());

  const container = document.getElementById("root");
  if (!container) {
    throw new Error("缺少 #root 挂载点");
  }
  createRoot(container).render(
    <StrictMode>
      <AppProviders>{content}</AppProviders>
    </StrictMode>,
  );
}
