import { dataPaths, loadServerSecret, openDatabase, SecretBox } from "@verbatim/db";
import { SHUTDOWN_DRAIN_MS, workerConfig } from "./config";
import { loadPlatforms } from "./platforms";
import { createWorker } from "./runner";
import { startUpSelfTest } from "./self-test";

export { createWorker } from "./runner";

if (import.meta.main) {
  const config = workerConfig();
  const db = openDatabase(config.dbPath);
  const paths = dataPaths(config.dataDir);
  const worker = createWorker({
    db,
    platforms: loadPlatforms(),
    paths,
    box: new SecretBox(loadServerSecret(config.secretFile)),
    settings: config.settings,
  });
  worker.start();
  const { workerId, concurrency, notesConcurrency } = config.settings;
  console.log(
    `Verbatim worker ${workerId} started (${concurrency} transcriptions and ${notesConcurrency} notes at a time)`,
  );
  // Beside the queue, which is already taking jobs: a second of ffmpeg on a clip that ships with
  // the code, recorded for /api/health (see self-test.ts). It never throws.
  const selfTesting = new AbortController();
  void startUpSelfTest({ paths, signal: selfTesting.signal });
  // The first signal lets running jobs finish (see `stop`); a second one stops waiting for them.
  const stop = async () => {
    selfTesting.abort();
    await worker.stop({ drainMs: SHUTDOWN_DRAIN_MS });
    db.$client.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
