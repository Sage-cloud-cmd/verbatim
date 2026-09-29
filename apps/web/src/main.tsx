import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ApiError } from "./api/client";
import { keys } from "./api/queries";
import { installDeleteFlush } from "./features/library/deleteQueue";
import { routeTree } from "./routeTree.gen";
import "./styles.css";

/** A 401 after we knew who the person was means the session ended: back to the login page. */
function onError(error: unknown) {
  if (!(error instanceof ApiError) || error.code !== "unauthorized") return;
  if (!queryClient.getQueryData(keys.me)) return;
  if (router.state.location.pathname === "/login") return;
  queryClient.clear();
  void router.navigate({
    to: "/login",
    search: { redirect: router.state.location.href, expired: true },
  });
}

const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      // Retry only when there was no answer at all; 4xx/5xx answers will not change by retrying.
      retry: (count, error) => error instanceof ApiError && error.code === "network" && count < 2,
    },
  },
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

installDeleteFlush(queryClient);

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
