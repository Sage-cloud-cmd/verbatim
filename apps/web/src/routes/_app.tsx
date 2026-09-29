import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createFileRoute,
  Link,
  Outlet,
  redirect,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { authClient } from "../api/auth";
import { ApiError } from "../api/client";
import { describeError } from "../api/errors";
import { meQuery } from "../api/queries";
import { ErrorNote } from "../components/common";
import { toast } from "../components/toast";
import { flushDeletes } from "../features/library/deleteQueue";

// Everything under here needs a signed-in person; the login page is outside.
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    try {
      const me = await context.queryClient.ensureQueryData(meQuery);
      return { me };
    } catch (error) {
      if (error instanceof ApiError && error.code === "unauthorized") {
        throw redirect({ to: "/login", search: { redirect: location.href } });
      }
      throw error;
    }
  },
  component: AppLayout,
  errorComponent: ({ error, reset }) => {
    const router = useRouter();
    return (
      <main className="page narrow">
        <h1>出了点问题</h1>
        <ErrorNote
          message={describeError(error)}
          onRetry={() => {
            reset();
            void router.invalidate();
          }}
        />
      </main>
    );
  },
});

function AppLayout() {
  const { data: me } = useQuery(meQuery);
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  async function signOut() {
    await flushDeletes(queryClient);
    try {
      await authClient.signOut();
    } catch {
      toast.error("退出时网络出错，请重试");
      return;
    }
    queryClient.clear();
    await navigate({ to: "/login", search: {} });
  }

  return (
    <div className="shell">
      <header className="topbar">
        <Link to="/" className="brand">
          Verbatim
        </Link>
        <nav className="nav" aria-label="主导航">
          <Link to="/" activeOptions={{ exact: true }}>
            视频库
          </Link>
          <Link to="/settings">设置</Link>
          {me?.role === "admin" ? <Link to="/admin">管理</Link> : null}
        </nav>
        <div className="account">
          <span className="muted account-name" title={me?.email}>
            {me?.name || me?.email}
          </span>
          <button type="button" className="small" onClick={signOut}>
            退出
          </button>
        </div>
      </header>
      <Outlet />
    </div>
  );
}
