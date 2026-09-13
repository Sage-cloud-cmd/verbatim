import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { domAnimation, LazyMotion, MotionConfig } from "motion/react";
import { useState, type ReactNode } from "react";

import { ToastProvider } from "../components/Toast";
import { TooltipProvider } from "../components/Tooltip";

/**
 * 每个页面入口共用的运行时底座。
 *
 * 刻意不从 components/index.ts 引入：那个 barrel 会把 Dialog、DropdownMenu
 * 一并拖进每个页面的首包。这里逐个模块引，用不到的组件才能被摇掉。
 */

function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // 任务状态本来就要轮询，短时间内重复请求同一份数据没有意义。
        staleTime: 30_000,
        // 网络抖动重试一次；再多会让「后端真的挂了」这件事被拖很久才暴露。
        retry: 1,
        refetchOnWindowFocus: false,
      },
      mutations: { retry: 0 },
    },
  });
}

export function AppProviders({ children }: { children: ReactNode }) {
  // 用 state 持有，避免 StrictMode 二次渲染或热更新时换掉整个缓存。
  const [queryClient] = useState(createQueryClient);

  return (
    <QueryClientProvider client={queryClient}>
      {/* reducedMotion="user" 让 motion 侧尊重系统设置；
          CSS 侧由 global.css 的媒体查询兜住，两条链路都要管。
          LazyMotion + domAnimation 只加载「变换 + 手势」这一档特性：
          motion 会进每个页面的首包，用全量版本要多背几十 KB，
          而我们只做 opacity/transform 的进出场，不做 layout / drag。
          代价：组件里必须用 <m.div> 而不是 <motion.div>，
          用了 <motion.div> 会把全量特性重新拖回来（features 反而失效）。 */}
      <MotionConfig reducedMotion="user">
        <LazyMotion features={domAnimation} strict>
          <TooltipProvider delayDuration={240} skipDelayDuration={400}>
            <ToastProvider>{children}</ToastProvider>
          </TooltipProvider>
        </LazyMotion>
      </MotionConfig>
    </QueryClientProvider>
  );
}
