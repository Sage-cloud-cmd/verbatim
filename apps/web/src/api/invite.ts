// What the join page (`/join`) calls. The invitation's code is its only credential: it goes in
// `INVITE_HEADER` on the two join routes and nowhere else — not on other routes, not in a URL.
// Unlike an upload link's calls these keep cookies on: accepting answers with the new account's
// session, which the browser has to keep.
import { INVITE_HEADER, type RouteDef, type RouteName, routes } from "@verbatim/contract";
import { type CallArgs, createApiClient, type Output } from "./client";

export type InviteRoute = "getInvite" | "acceptInvite";

export type InviteClient = <N extends InviteRoute>(
  name: N,
  ...rest: CallArgs<N>
) => Promise<Output<N>>;

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export function createInviteClient(
  code: string,
  fetchImpl: Fetch = (input, init) => globalThis.fetch(input, init),
): InviteClient {
  const call = createApiClient({
    fetch: (input, init) =>
      fetchImpl(input, {
        ...init,
        credentials: "same-origin",
        headers: { ...(init.headers as Record<string, string>), [INVITE_HEADER]: code },
      }),
  });
  return function inviteCall<N extends InviteRoute>(
    name: N,
    ...rest: CallArgs<N>
  ): Promise<Output<N>> {
    // The type already says so; this keeps a cast or a renamed route from carrying the code.
    const def: RouteDef = routes[name as RouteName];
    if (def.access !== "invite") return Promise.reject(new Error(`${name} is not a join route`));
    return call(name, ...rest);
  };
}
