import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SHUTDOWN_DRAIN_MS } from "./config";

test("systemd gives the worker longer to stop than the worker gives its jobs, and signals only the worker", () => {
  const unit = readFileSync(
    join(import.meta.dir, "../../../deploy/verbatim-worker.service"),
    "utf8",
  );
  const setting = (name: string) => new RegExp(`^${name}=(.+)$`, "m").exec(unit)?.[1]?.trim();
  // Killed mid-wait, running jobs are neither finished nor handed back: they sit until their
  // leases run out. Handing back what is left needs a little time after the wait, too.
  const stopMs = Number(setting("TimeoutStopSec")) * 1000;
  expect(stopMs).toBeGreaterThanOrEqual(SHUTDOWN_DRAIN_MS + 15_000);
  // With the default mode every running job's ffmpeg gets the stop signal as well and the job
  // fails instead of finishing.
  expect(setting("KillMode")).toBe("mixed");
});
