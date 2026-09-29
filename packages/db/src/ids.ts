/** 128 random bits, base64url: short enough for URLs, unguessable across people. */
export function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Buffer.from(bytes).toString("base64url");
}

/** Whether an error is SQLite rejecting a UNIQUE / PRIMARY KEY duplicate. */
export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/.test(error.message);
}
