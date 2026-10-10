import { dataPaths, loadServerSecret, openDatabase, SecretBox } from "@verbatim/db";
import { SHUTDOWN_DRAIN_MS, workerConfig } from "./config";
import { loadPlatforms } from "./platforms";
import { createWorker } from "./runner";

export { createWorker } from "./runner";

if (import.meta.main) {
  const config = workerConfig();
  const db = openDatabase(config.dbPath);
  const worker = createWorker({
    db,
    platforms: loadPlatforms(),
    paths: dataPaths(config.dataDir),
    box: new SecretBox(loadServerSecret(config.secretFile)),
    settings: config.settings,
  });
  worker.start();
  const { workerId, concurrency, notesConcurrency } = config.settings;
  console.log(
    `Verbatim worker ${workerId} started (${concurrency} transcriptions and ${notesConcurrency} notes at a time)`,
  );
  // The first signal lets running jobs finish (see `stop`); a second one stops waiting for them.
  const stop = async () => {
    await worker.stop({ drainMs: SHUTDOWN_DRAIN_MS });
    db.$client.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
