// Global styles first: route modules below import their own stylesheets, which must win.
import "./styles/index.css";
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ApiError } from "./api/client";
import { discardEarly } from "./api/early";
import { isRestartAnswer, retryRead } from "./api/errors";
import { keepQueries, loadKept } from "./api/persist";
import { shelf } from "./api/persistStore";
import { forgetWhoIsSignedIn, keys } from "./api/queries";
import { markServerDown, markServerUp, markSessionExpired } from "./components/status";
import { installDeleteFlush } from "./features/library/deleteQueue";
import { noteLocation } from "./features/library/returnTo";
import { uploadsNow } from "./features/library/uploads";
import { installBuildReload } from "./lib/newBuild";
import { installTheme } from "./lib/theme";
import { routeTree } from "./routeTree.gen";
import { installWorker, runningBuild } from "./sw/register";

/**
 * A 401 after we knew who the person was means the session ended: stop and ask to sign in. When
 * all the page shows is what the browser kept from last time (the server has not confirmed any
 * of it during this visit), it is taken away and the login page opens instead.
 */
function onError(error: unknown) {
  if (!(error instanceof ApiError) || error.code !== "unauthorized") return;
  const fromLastTime = keeper.unconfirmed();
  void keeper.forget();
  if (!queryClient.getQueryData(keys.me)) return;
  if (router.state.location.pathname === "/login") return;
  if (!fromLastTime) {
    markSessionExpired();
    return;
  }
  const here = router.state.location.href;
  // After the query that failed has finished reporting: this empties the cache it is in.
  queueMicrotask(() => {
    discardEarly();
    forgetWhoIsSignedIn(queryClient);
    void router.navigate({ to: "/login", search: { redirect: here, expired: true } });
  });
}

const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error) => {
      // No answer at all: the whole page is stale, so it gets the banner rather than a toast.
      // Any other error is still an answer, so the server is reachable again.
      if (error instanceof ApiError && error.code === "network")
        markServerDown(isRestartAnswer(error) ? "restarting" : "unreachable");
      else markServerUp();
      onError(error);
    },
    onSuccess: markServerUp,
  }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: retryRead,
      // Asked even when the browser says it is offline: the request then fails at once, which
      // raises the banner, instead of waiting in silence for the connection to come back.
      networkMode: "always",
    },
    mutations: { networkMode: "always" },
  },
});

// The browser noticing the connection is gone is the same news, sooner; when it is back, ask
// for everything on screen again right away.
window.addEventListener("offline", () => markServerDown("unreachable"));
window.addEventListener("online", () => {
  markServerUp();
  void queryClient.refetchQueries({ type: "active" });
});

const router = createRouter({
  routeTree,
  context: { queryClient },
  // A link the pointer rests on (or the keyboard focuses) gets its page ready: its code, and what
  // the page reads (the video page's loader). After 150 ms: a pointer only passing over a card on
  // its way to another fetches nothing. A finger down on a link starts at once.
  defaultPreload: "intent",
  defaultPreloadDelay: 150,
  defaultPreloadStaleTime: 0,
  scrollRestoration: true,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

// The back arrow needs to know which page came before (features/library/returnTo.ts).
router.subscribe("onResolved", ({ toLocation }) =>
  noteLocation(toLocation.state.__TSR_index, toLocation.pathname, toLocation.search),
);

// What the page shows is kept in the browser for the next visit to open on (api/persist.ts).
const keeper = keepQueries(queryClient, shelf, {
  // Who is signed in decided which pages may be shown: decided again for the person it is now.
  onOtherPerson: () => void router.invalidate(),
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") void keeper.flush();
});
window.addEventListener("pagehide", () => void keeper.flush());

installDeleteFlush(queryClient);
installTheme();
// The worker says when the browser holds another build; the tab moves to it when that costs
// the person nothing (lib/newBuild.ts).
const builds = installBuildReload({
  running: runningBuild(),
  uploading: () => uploadsNow().progress !== null || uploadsNow().held !== null,
  // Only while it would come back as it is: scrolled further than is kept, a reload loses the place.
  onLibrary: () => router.state.location.pathname === "/" && keeper.keepsWhole(),
  keep: () => keeper.flush(),
});
installWorker(builds.shellReady);

// What was kept from last time goes in before the first page is decided on, so that it opens on
// the library or the video at once instead of on a wait for the server. Reading it takes a few
// milliseconds; a browser that does not answer is not waited for.
const KEPT_WAIT_MS = 300;
const waited = new Promise<null>((resolve) => setTimeout(resolve, KEPT_WAIT_MS, null));
void Promise.race([loadKept(shelf), waited]).then((kept) => {
  if (kept) keeper.restore(kept);
  const root = document.getElementById("root");
  if (!root) return;
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
});
