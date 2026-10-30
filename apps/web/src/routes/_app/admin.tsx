import { createFileRoute, Link } from "@tanstack/react-router";
import { Icon } from "../../components/Icon";
import { DeepTutorAdmin } from "../../features/admin/DeepTutor";
import { InvitesAdmin } from "../../features/admin/Invites";
import { SponsorshipAdmin } from "../../features/admin/Sponsorship";
import { SystemAdmin } from "../../features/admin/System";
import { UsersAdmin } from "../../features/admin/Users";
import "../../features/admin/admin.css";
import "../../features/admin/invites.css";

export const Route = createFileRoute("/_app/admin")({
  component: AdminPage,
});

function AdminPage() {
  const { me } = Route.useRouteContext();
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
      <InvitesAdmin />
      <DeepTutorAdmin />
      <SponsorshipAdmin />
      <SystemAdmin />
    </main>
  );
}
