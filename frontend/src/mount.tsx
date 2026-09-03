import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import "./design/global.css";
import { AppProviders } from "./app/AppProviders";
import { Placeholder } from "./Placeholder";

/** 每个页面入口共用的挂载逻辑：找到 #root，套上运行时底座，渲染页面内容。 */
export function mount(page: string, content?: ReactNode): void {
  const container = document.getElementById("root");
  if (!container) {
    throw new Error("缺少 #root 挂载点");
  }
  createRoot(container).render(
    <StrictMode>
      <AppProviders>{content ?? <Placeholder page={page} />}</AppProviders>
    </StrictMode>,
  );
}
