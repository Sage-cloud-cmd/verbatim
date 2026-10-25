import { createApi } from "../lib/api";
import { readSettings } from "../lib/settings";
import { refusals } from "./refusals";

/**
 * The worker's one line to the Verbatim server. What the server says about the token on the way
 * is remembered for pairing with the website (`refusals`).
 */
export const api = createApi({
  fetch: (url, init) => fetch(url, init),
  readSettings,
  tokenRefused: (settings) => void refusals.refused(settings).catch(() => undefined),
  tokenAccepted: () => void refusals.accepted().catch(() => undefined),
});
