// How much one request asks for. On their own, without imports, so vite.config.ts can hand them
// to the early-request script (./earlyScript.ts) without loading the app.

/** Cards per page of a list. */
export const PAGE_SIZE = 24;

/** Segments per transcript request: the contract's maximum, which holds any transcript whole. */
export const TRANSCRIPT_LIMIT = 10_000;
