import { useState } from "react";

/**
 * 构建链路的活体探针，不是界面设计。
 *
 * 这一步只需要证明三件事：TSX 能编译、React 能挂载、状态更新能驱动重渲染。
 * 视觉方向和业务功能都是后续独立任务，这里刻意不引入任何样式体系。
 */
export function Placeholder({ page }: { page: string }) {
  const [count, setCount] = useState(0);
  return (
    <main data-testid="placeholder" data-page={page}>
      <h1>{page}</h1>
      <p>React 已挂载（占位页，非最终视觉）。</p>
      <button type="button" data-testid="counter" onClick={() => setCount((n) => n + 1)}>
        计数器：{count}
      </button>
    </main>
  );
}
