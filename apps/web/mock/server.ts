// Development mock API: `bun run mock` (port 5311). Vite proxies /api here during development.
// MOCK_MAX_UPLOAD_BYTES shrinks the upload limit to exercise 413 handling.
// MOCK_OFFSITE=off|ok|late|failing picks the off-site backup state on the admin page.
// MOCK_RETENTION=30|90|180|forever is how long audio stays at start (default 180).
// Upload links (`/u#<code>`): three fixed ones are printed at startup, one per state;
// `curl -X POST 'http://127.0.0.1:5311/api/__mock/upload-link?state=open'` makes another.
// MOCK_EXTENSION_LATEST=0.2.3 is the extension version /downloads offers (default 0.2.2); `none`
// answers like a server without a release, to see the install page's "no package" state.
// MOCK_WORKER=down starts with the worker stopped (queued videos stay queued, /api/health says so);
// `curl -X POST 'http://127.0.0.1:5311/api/__mock/worker?alive=true'` starts it, `alive=false` stops it.
// A video whose speakers arrive after its text: the seeded 「圆桌：…」, or submit a link with
// "speakers" in it (https://media.example.com/speakers-talk.mp3).
// A long video whose text can be read while it is recognised (36 minutes, about 40 s to finish):
// submit a link with "long" in it (https://media.example.com/long-lecture.mp3).
// Series: admin@ and member@ have the 9-part Bilibili series in every state (the admin's with an
// overview), member@ also a 3-lesson course and no notes model (MOCK_BILIBILI_SERIES, MOCK_COURSE).
// Accounts are `seedUsers` in fixtures.ts. weak@verbatim.test has a password that is too easy to
// guess: signing in with it is refused, and the sign-in page asks for a new one (restart the mock
// to get the weak one back).
import type { MediaRetentionDays } from "@verbatim/contract";
import { createMockApp, MOCK_UPLOAD_LINKS } from "./app";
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
const app = createMockApp({
  latencyMs: 250,
  log: true,
  maxUploadBytes,
  offsite,
  mediaRetentionDays,
  extensionLatest: latest === "none" ? null : latest,
  workerAlive: process.env.MOCK_WORKER !== "down",
  demoSeries: true,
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
