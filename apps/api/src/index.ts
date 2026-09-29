import { apiConfig } from "./config";
import { loadPlatforms } from "./platforms";
import { createServer } from "./server";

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
    // Imports download audio inside the request; don't cut them off while idle-waiting.
    idleTimeout: 255,
  });
  console.log(
    `Verbatim API listening on http://${config.host}:${http.port} (public ${config.publicOrigin})`,
  );
  const stop = () => {
    http.stop();
    server.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
