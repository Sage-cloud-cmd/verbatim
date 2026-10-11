// Global styles first: route modules below import their own stylesheets, which must win.
import "./styles/index.css";
import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ApiError } from "./api/client";
import { retryRead } from "./api/errors";
import { keys } from "./api/queries";
import { markServerDown, markServerUp, markSessionExpired } from "./components/status";
import { installDeleteFlush } from "./features/library/deleteQueue";
import { noteLocation } from "./features/library/returnTo";
import { uploadsNow } from "./features/library/uploads";
import { installBuildReload } from "./lib/newBuild";
import { installTheme } from "./lib/theme";
import { routeTree } from "./routeTree.gen";
import { installWorker, runningBuild } from "./sw/register";

/** A 401 after we knew who the person was means the session ended: stop and ask to sign in. */
function onError(error: unknown) {
  if (!(error instanceof ApiError) || error.code !== "unauthorized") return;
  if (!queryClient.getQueryData(keys.me)) return;
  if (router.state.location.pathname === "/login") return;
  markSessionExpired();
}

const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error) => {
      // No answer at all: the whole page is stale, so it gets the banner rather than a toast.
      // Any other error is still an answer, so the server is reachable again.
      if (error instanceof ApiError && error.code === "network") markServerDown();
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
window.addEventListener("offline", markServerDown);
window.addEventListener("online", () => {
  markServerUp();
  void queryClient.refetchQueries({ type: "active" });
});

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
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

installDeleteFlush(queryClient);
installTheme();
// The worker says when the browser holds another build; the tab moves to it when that costs
// the person nothing (lib/newBuild.ts).
const builds = installBuildReload({
  running: runningBuild(),
  uploading: () => uploadsNow().progress !== null || uploadsNow().held !== null,
  onNavigated: (listener) =>
    router.subscribe("onBeforeLoad", ({ pathChanged }) => {
      if (pathChanged) listener();
    }),
});
installWorker(builds.shellReady);

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
}
