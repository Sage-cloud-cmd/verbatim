// Development mock API: `bun run mock` (port 5311). Vite proxies /api here during development.
// MOCK_MAX_UPLOAD_BYTES shrinks the upload limit to exercise 413 handling.
// MOCK_OFFSITE=off|ok|late|failing picks the off-site backup state on the admin page.
// MOCK_RETENTION=30|90|180|forever is how long audio stays at start (default 180).
import type { MediaRetentionDays } from "@verbatim/contract";
import { createMockApp } from "./app";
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
const app = createMockApp({
  latencyMs: 250,
  log: true,
  maxUploadBytes,
  offsite,
  mediaRetentionDays,
});

setInterval(app.tick, 1500);

const server = Bun.serve({
  port,
  hostname: "127.0.0.1",
  maxRequestBodySize: 8 * 1024 ** 3,
  fetch: app.fetch,
});

console.log(`mock API on ${server.url}`);
