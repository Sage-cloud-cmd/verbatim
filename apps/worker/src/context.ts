import type { Platforms } from "@verbatim/core";
import type { DataPaths, Db, JobRow, JobStage, SecretBox } from "@verbatim/db";
import type { WorkerSettings } from "./config";

/**
 * A speech-recognition slot whose last call was refused for its account (no balance left, or a
 * key the provider rejects), and which saving of the slot that was (`slotSavedAt`, the row's
 * `updatedAt`): saving the slot again is what says the owner has done something about it.
 */
export type AsrRefusal = {
  code: "asr_quota_exceeded" | "asr_auth_failed";
  /** What the provider's refusal meant, in the words the failure carried. */
  detail: string | null;
  slotSavedAt: number;
  at: number;
};

/**
 * Per person, then per slot: the refusals one worker has seen since it started. Kept in memory
 * only: a worker that restarts tries one transcription before it knows again.
 */
export type AsrRefusals = Map<string, Map<"asr_primary" | "asr_backup", AsrRefusal>>;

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
  /** The worker's own record of whose recognizers are refusing (see `refusedEverywhere`). */
  asrRefusals: AsrRefusals;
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
