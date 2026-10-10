import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Outlet, redirect, useNavigate, useRouter } from "@tanstack/react-router";
import { discardEarly } from "../api/early";
import { describeError } from "../api/errors";
import { meQuery, whoIsSignedIn } from "../api/queries";
import { ErrorNote } from "../components/common";
import { Icon } from "../components/Icon";
import {
  clearSessionExpired,
  OfflineBanner,
  SessionExpiredDialog,
  useServerDown,
} from "../components/status";
import { TopBar } from "../components/TopBar";
import { toast } from "../components/toast";
import { flushDeletes } from "../features/library/deleteQueue";

// Everything under here needs a signed-in person; the login page is outside.
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    const me = await whoIsSignedIn(context.queryClient);
    if (!me) throw redirect({ to: "/login", search: { redirect: location.href } });
    return { me };
  },
  component: AppLayout,
  errorComponent: ({ error, reset }) => {
    const router = useRouter();
    return (
      <main className="message-page">
        <span className="message-page-icon">
          <Icon name="error" />
        </span>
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
  const router = useRouter();
  const offline = useServerDown();

  async function signOut() {
    await flushDeletes(queryClient);
    try {
      // The sign-in library is only needed here and on the login page: fetched when asked for,
      // not with every page.
      const { authClient } = await import("../api/auth");
      await authClient.signOut();
    } catch {
      toast.error("退出时网络出错，请重试");
      return;
    }
    discardEarly();
    queryClient.clear();
    await navigate({ to: "/login", search: {} });
  }

  function signInAgain() {
    const here = router.state.location.href;
    clearSessionExpired();
    discardEarly();
    queryClient.clear();
    void navigate({ to: "/login", search: { redirect: here, expired: true } });
  }

  return (
    <div className="shell" data-offline={offline}>
      <TopBar me={me} onSignOut={signOut}>
        <OfflineBanner />
        <div className="app-main">
          <Outlet />
        </div>
      </TopBar>
      <SessionExpiredDialog onSignIn={signInAgain} />
    </div>
  );
}
