import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Outlet, redirect, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { discardEarly } from "../api/early";
import { describeError } from "../api/errors";
import { forgetKept } from "../api/persistStore";
import { forgetWhoIsSignedIn, keys, meQuery, whoIsSignedIn } from "../api/queries";
import { NOT_UPLOADABLE } from "../api/upload";
import { ErrorNote } from "../components/common";
import { Icon } from "../components/Icon";
import {
  clearSessionExpired,
  OfflineBanner,
  SessionExpiredDialog,
  useServerDown,
} from "../components/status";
import { TopBar } from "../components/TopBar";
import { dismissToast, showToast, toast } from "../components/toast";
import { flushDeletes } from "../features/library/deleteQueue";
import { FileDropZone, handOver, installFileDrops } from "../features/library/FileDrop";
import { truncate } from "../lib/format";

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
  const signingOut = useRef(false);

  async function signOut() {
    if (signingOut.current) return;
    signingOut.current = true;
    // Said at once: the server takes a moment to answer, and until it has the page stays.
    const saying = showToast("正在退出…", { durationMs: 60_000 });
    // From this click on nothing of the person stays in the browser, whatever the network does.
    void forgetKept();
    try {
      // All at the same time: deletes still waiting out their undo, the sign-in library (only
      // needed here and on the login page, so fetched when asked for), and the login page itself.
      const [{ authClient }] = await Promise.all([
        import("../api/auth"),
        flushDeletes(queryClient),
        router.loadRouteChunk(router.routesByPath["/login"])?.catch(() => undefined),
      ]);
      const { error } = await authClient.signOut();
      if (error) throw error;
    } catch {
      dismissToast(saying);
      toast.error("退出时网络出错，请重试");
      // Still signed in: once the server says so again, what the page shows is kept again.
      void queryClient.invalidateQueries({ queryKey: keys.me });
      signingOut.current = false;
      return;
    }
    dismissToast(saying);
    discardEarly();
    // The login page opens straight away: that nobody is signed in is known, not asked again.
    forgetWhoIsSignedIn(queryClient);
    await navigate({ to: "/login", search: {} });
  }

  function signInAgain() {
    const here = router.state.location.href;
    clearSessionExpired();
    discardEarly();
    forgetWhoIsSignedIn(queryClient);
    void navigate({ to: "/login", search: { redirect: here, expired: true } });
  }

  // A sound or video file dragged onto any page: the library takes it at once
  // (features/library/FileDrop.tsx); anywhere else it is offered, and goes up only if the person
  // takes it there, then and there. Any other file is not taken, and the person is told why.
  useEffect(
    () =>
      installFileDrops({
        elsewhere: (file) =>
          showToast(`「${truncate(file.name, 24)}」要到视频库上传`, {
            tone: "info",
            durationMs: 10_000,
            action: {
              label: "去上传",
              onClick: () => {
                handOver(file);
                void navigate({ to: "/" });
              },
            },
          }),
        refused: (file, why) =>
          showToast(
            why === "install"
              ? "安装包要拖到浏览器的扩展管理页上松手，不是这个页面"
              : `「${truncate(file.name, 24)}」${NOT_UPLOADABLE}`,
            { tone: "info" },
          ),
      }),
    [navigate],
  );

  return (
    <div className="shell" data-offline={offline}>
      <TopBar me={me} onSignOut={signOut}>
        <OfflineBanner />
        <div className="app-main">
          <Outlet />
        </div>
      </TopBar>
      <SessionExpiredDialog onSignIn={signInAgain} />
      <FileDropZone />
    </div>
  );
}
