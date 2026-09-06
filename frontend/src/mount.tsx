import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import "./design/global.css";
import { applyThemePreference, readThemePreference } from "./design/theme";
import { AppProviders } from "./app/AppProviders";

/**
 * 每个页面入口共用的挂载逻辑：找到 #root，套上运行时底座，渲染页面内容。
 *
 * content 是必填的。原来它可选，缺省时渲染一个构建探针（Placeholder：裸标题
 * 加一个计数器按钮）——那条链路只剩 /next/login 与 /next/admin 在走，而
 * 「React 挂得上」早就由三个真实页面证明过了。两页现在各自给自己的外壳，
 * 探针整个删掉，于是不会再有页面能「忘了传内容」却仍然渲染出东西。
 */
export function mount(content: ReactNode): void {
  // 主题偏好在这里落到 <html data-theme> 上，而不是等某个顶栏的 useTheme 生效：
  // /next/login 与 /next/admin 没有顶栏，原来它们**永远跟随系统**——用户在
  // 工作台选了深色，这两页仍然是亮的。放在挂载前还顺带省掉一次首帧闪色。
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
