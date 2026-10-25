import { createFileRoute, Link } from "@tanstack/react-router";
import { Icon } from "../../components/Icon";
import { SystemAdmin } from "../../features/admin/System";
import { UsersAdmin } from "../../features/admin/Users";
import { useTitle } from "../../lib/useTitle";
import "../../features/admin/admin.css";

export const Route = createFileRoute("/_app/admin")({
  component: AdminPage,
});

function AdminPage() {
  const { me } = Route.useRouteContext();
  useTitle(me.role === "admin" ? "管理" : "没有权限");
  if (me.role !== "admin") {
    return (
      <main className="message-page">
        <span className="message-page-icon">
          <Icon name="lock" />
        </span>
        <h1>没有权限</h1>
        <p>只有管理员可以打开这个页面。</p>
        <Link to="/" className="btn btn-card">
          回到视频库
        </Link>
      </main>
    );
  }
  return (
    <main className="admin">
      <UsersAdmin />
      <SystemAdmin />
    </main>
  );
}
