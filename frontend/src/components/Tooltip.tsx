import * as Radix from "@radix-ui/react-tooltip";
import type { ReactNode } from "react";

import styles from "./Tooltip.module.css";

/**
 * 提示气泡。只承载补充说明，绝不放操作必需的信息——触屏上它根本不出现。
 * 全局的 <Radix.Provider> 在 AppProviders 里，这里不重复包。
 */
export function Tooltip({
  content,
  children,
  side = "top",
}: {
  content: ReactNode;
  children: ReactNode;
  side?: "top" | "right" | "bottom" | "left" | undefined;
}) {
  return (
    <Radix.Root>
      <Radix.Trigger asChild>{children}</Radix.Trigger>
      <Radix.Portal>
        <Radix.Content className={styles.content} side={side} sideOffset={6}>
          {content}
          <Radix.Arrow className={styles.arrow} width={10} height={5} />
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}

export const TooltipProvider = Radix.Provider;
