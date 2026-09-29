import { createFileRoute, Link } from "@tanstack/react-router";
import { UsersAdmin } from "../../features/admin/Users";

export const Route = createFileRoute("/_app/admin")({
  component: AdminPage,
});

function AdminPage() {
  const { me } = Route.useRouteContext();
  if (me.role !== "admin") {
    return (
      <main className="page narrow">
        <h1>没有权限</h1>
        <p className="muted">只有管理员可以打开这个页面。</p>
        <Link to="/">回到视频库</Link>
      </main>
    );
  }
  return (
    <main className="page">
      <h1>管理</h1>
      <UsersAdmin />
    </main>
  );
}
