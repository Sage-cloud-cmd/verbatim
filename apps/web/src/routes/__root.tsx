import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Link, Outlet } from "@tanstack/react-router";
import { Icon } from "../components/Icon";
import { Toaster } from "../components/toast";
import { useTitle } from "../lib/useTitle";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: () => (
    <>
      <Outlet />
      <Toaster />
    </>
  ),
  notFoundComponent: NotFound,
});

function NotFound() {
  useTitle("页面不存在");
  return (
    <main className="message-page">
      <span className="message-page-icon">
        <Icon name="link_off" />
      </span>
      <h1>页面不存在</h1>
      <p>这个地址没有对应的页面。</p>
      <Link to="/" className="btn btn-card">
        回到视频库
      </Link>
    </main>
  );
}
