import { z } from "zod";

export const Id = z.string().min(1).max(64);
export const IsoDateTime = z.iso.datetime();
export const Milliseconds = z.number().int().nonnegative();
export const Title = z.string().trim().min(1).max(200);

/** Errors a request can fail with. The HTTP status is fixed per code (see `apiErrorStatus`). */
export const ApiErrorCode = z.enum([
  "validation_failed",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "limit_reached",
  "payload_too_large",
  "unsupported_source",
  /** Something this server depends on (DeepTutor) is not connected or not answering. */
  "unavailable",
  "internal",
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCode>;

export const apiErrorStatus = {
  validation_failed: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  limit_reached: 429,
  payload_too_large: 413,
  unsupported_source: 422,
  unavailable: 503,
  internal: 500,
} as const satisfies Record<ApiErrorCode, number>;

export const ApiError = z.object({
  error: z.object({ code: ApiErrorCode, message: z.string() }),
});
export type ApiError = z.infer<typeof ApiError>;

/** Why a background job failed. Shown to people as translated text, to models as the code. */
export const JobErrorCode = z.enum([
  "source_unavailable",
  "source_unsupported",
  "media_too_long",
  "media_too_large",
  "download_failed",
  "asr_not_configured",
  "asr_auth_failed",
  "asr_quota_exceeded",
  "asr_failed",
  /** This month's allowance of transcription on the site's keys is used up (`Sponsorship`). */
  "sponsor_quota_exceeded",
  "llm_not_configured",
  "llm_auth_failed",
  "llm_quota_exceeded",
  "llm_failed",
  "timed_out",
  "canceled",
  "internal",
]);
export type JobErrorCode = z.infer<typeof JobErrorCode>;

export const JobError = z.object({ code: JobErrorCode, detail: z.string().nullable() });
export type JobError = z.infer<typeof JobError>;

export const Cursor = z.string().min(1).max(1024);

export function page<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), nextCursor: Cursor.nullable() });
}
