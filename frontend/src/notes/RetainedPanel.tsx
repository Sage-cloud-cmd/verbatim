import { useLayoutEffect, useRef, type ReactNode } from "react";
import styles from "./workspace.module.css";

/** 保活面板隐藏时仍保留最近尺寸，避免画布的 ResizeObserver 把 0×0 当成新布局。
 * hidden + aria-hidden + inert 隔离读屏、焦点和交互；离屏定位不占布局空间。
 */
export function RetainedPanel({ active, name, children }: { active: boolean; name: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || !active) return;
    const measure = () => {
      const box = node.getBoundingClientRect();
      node.style.setProperty("--retained-width", `${box.width}px`);
      node.style.setProperty("--retained-height", `${box.height}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [active]);
  return <div ref={ref} className={styles.tabPanel} hidden={!active} inert={!active} aria-hidden={!active} data-ai-panel={name}>{children}</div>;
}
