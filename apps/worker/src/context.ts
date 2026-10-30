import type { Platforms } from "@verbatim/core";
import type { DataPaths, Db, JobRow, JobStage, SecretBox } from "@verbatim/db";
import type { WorkerSettings } from "./config";

/** What a job handler gets: its job, an abort signal, scratch space and a progress reporter. */
export type JobContext = {
  db: Db;
  platforms: Platforms;
  paths: DataPaths;
  box: SecretBox;
  settings: WorkerSettings;
  job: JobRow;
  signal: AbortSignal;
  workDir: string;
  progress: (stage: JobStage, percent: number) => void;
  now: () => number;
  /**
   * Seconds of audio each person has on lent keys in this worker right now (`Sponsorship` in the
   * contract). They count against the month's allowance until the job ends, so that videos
   * transcribed side by side cannot each fit into the same remaining minutes.
   */
  lentInFlight: Map<string, number>;
};

/** Thrown inside a completion transaction when the lease is gone: roll back, drop the result. */
export class LeaseLost extends Error {
  constructor() {
    super("lease lost");
    this.name = "LeaseLost";
  }
}
