import { apiConfig } from "./config";
import { loadPlatforms } from "./platforms";
import { createServer } from "./server";
import { STOP_GRACE_MS, shutDown } from "./shutdown";

export { createServer } from "./server";

if (import.meta.main) {
  const config = apiConfig();
  const server = createServer(config, loadPlatforms());
  const http = Bun.serve({
    hostname: config.host,
    port: config.port,
    fetch: server.app.fetch,
    // Uploads stream up to the upload limit; JSON routes cap their own bodies.
    maxRequestBodySize: config.limits.maxUploadBytes + 1024 * 1024,
    // An MCP call may hold on for a transcript for minutes without a byte going either way.
    idleTimeout: 255,
  });
  console.log(
    `Verbatim API listening on http://${config.host}:${http.port} (public ${config.publicOrigin})`,
  );
  server.backfillSeries().catch((error: unknown) => {
    console.error("putting earlier videos into series failed:", error);
  });
  let stopping = false;
  const stop = () => {
    // Asked a second time: stop waiting for what is in flight.
    if (stopping) process.exit(0);
    stopping = true;
    shutDown({
      stopAccepting: () => {
        // Waiting calls would otherwise hold the stop for the whole grace period.
        server.stopWaits();
        return http.stop();
      },
      background: server.downloads,
      closeConnections: () => http.stop(true),
      close: server.close,
      graceMs: STOP_GRACE_MS,
    }).then(
      ({ answered }) => {
        if (!answered) console.warn("stopped with requests still in flight: they were cut off");
        process.exit(0);
      },
      (error) => {
        console.error("stopping failed:", error);
        process.exit(1);
      },
    );
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
