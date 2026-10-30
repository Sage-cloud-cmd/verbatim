// Development mock API: `bun run mock` (port 5311). Vite proxies /api here during development.
// MOCK_MAX_UPLOAD_BYTES shrinks the upload limit to exercise 413 handling.
// MOCK_OFFSITE=off|ok|late|failing picks the off-site backup state on the admin page.
// MOCK_RETENTION=30|90|180|forever is how long audio stays at start (default 180).
// Upload links (`/u#<code>`): three fixed ones are printed at startup, one per state;
// `curl -X POST 'http://127.0.0.1:5311/api/__mock/upload-link?state=open'` makes another.
// MOCK_EXTENSION_LATEST=0.2.3 is the extension version /downloads offers (default 0.2.2); `none`
// answers like a server without a release, to see the install page's "no package" state.
// MOCK_SPONSOR=off|on|used-up is whether 站长 lends keys at start (default off). Sign in as 小林
// (member@verbatim.test, no keys) for the lent state and its allowance, or as 阿青
// (new@verbatim.test, no keys, no videos) for the empty library's checklist.
// Invitations (`/join#<code>`): four fixed ones are printed at startup, one per state;
// `curl -X POST 'http://127.0.0.1:5311/api/__mock/invite?state=open'` makes another (also
// used_up, expired, revoked). While the mock is connected to a DeepTutor (see MOCK_DEEPTUTOR) the
// join page and the invitation's wording speak of DeepTutor, and a new account goes there.
// MOCK_DEEPTUTOR=off|ok|slow|failing|no-models is the DeepTutor this server feeds (default ok):
// `/sso/deeptutor` ends on a page that stands in for it; `slow` takes several seconds, `failing`
// is a DeepTutor that is down, `no-models` one with nothing to lend, `off` a server without one.
import type { MediaRetentionDays } from "@verbatim/contract";
import {
  createMockApp,
  deeptutorStates,
  MOCK_INVITES,
  MOCK_UPLOAD_LINKS,
  sponsorStates,
} from "./app";
import { offsiteStates } from "./system";

const port = Number(process.env.MOCK_PORT ?? 5311);
const maxUploadBytes = process.env.MOCK_MAX_UPLOAD_BYTES
  ? Number(process.env.MOCK_MAX_UPLOAD_BYTES)
  : undefined;
const offsite = offsiteStates.find((state) => state === process.env.MOCK_OFFSITE);
const retention = process.env.MOCK_RETENTION;
const mediaRetentionDays: MediaRetentionDays | undefined =
  retention === "forever"
    ? null
    : retention === "30" || retention === "90" || retention === "180"
      ? (Number(retention) as 30 | 90 | 180)
      : undefined;
const latest = process.env.MOCK_EXTENSION_LATEST;
const sponsor = sponsorStates.find((state) => state === process.env.MOCK_SPONSOR);
const deeptutor = deeptutorStates.find((state) => state === process.env.MOCK_DEEPTUTOR) ?? "ok";
const app = createMockApp({
  latencyMs: 250,
  log: true,
  maxUploadBytes,
  offsite,
  mediaRetentionDays,
  extensionLatest: latest === "none" ? null : latest,
  deeptutor,
  sponsor,
});

setInterval(app.tick, 1500);

const server = Bun.serve({
  port,
  hostname: "127.0.0.1",
  maxRequestBodySize: 8 * 1024 ** 3,
  fetch: app.fetch,
});

console.log(`mock API on ${server.url}`);
// Development only: fixed upload links, one per state. Open them on the page's own origin.
for (const [state, code] of Object.entries(MOCK_UPLOAD_LINKS)) {
  console.log(`upload link (${state}): /u#${code}`);
}
// Development only: fixed invitations, one per state.
for (const [state, code] of Object.entries(MOCK_INVITES)) {
  console.log(`invitation (${state}): /join#${code}`);
}
