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
  /** One line for the server log: ids, counts and times only, never titles, text or keys. */
  log: (message: string) => void;
  /**
   * Work that goes on after the job has ended (speakers that arrive after the text). It starts at
   * once, takes none of the worker's job slots, cannot use `workDir`, and is told to stop through
   * its own signal when the worker shuts down.
   */
  afterwards: (work: (signal: AbortSignal) => Promise<void>) => void;
};

/** Thrown inside a completion transaction when the lease is gone: roll back, drop the result. */
export class LeaseLost extends Error {
  constructor() {
    super("lease lost");
    this.name = "LeaseLost";
  }
}
