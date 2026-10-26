import type {
  ApiErrorCode,
  BilibiliParts,
  BilibiliPartsImport,
  CreateVideoRequest,
  CreateVideoResponse,
  ImportRequest,
  LibraryCategories,
  LibraryItemsPage,
  LibrarySort,
  ListVideosQuery,
  Notes,
  SearchQuery,
  SearchResult,
  SeriesDetail,
  SeriesOverview,
  SeriesSummary,
  TokenKind,
  TranscriptPage,
  TranscriptQuery,
  UpdateNotesRequest,
  UploadLinkState,
  VideoDetail,
  VideoPage,
  VideoSummary,
} from "@verbatim/contract";

export type UserId = string;

/** A request-level failure. HTTP maps `code` through `apiErrorStatus`; MCP returns it as a tool error. */
export class DomainError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    message: string = code,
  ) {
    super(message);
    this.name = "DomainError";
  }
}

/**
 * Everything a person can do with their own library. Every method is scoped to `userId`;
 * another person's video id behaves exactly like a missing one (`not_found`).
 * Implemented by the server lane (packages/core use-cases over packages/db).
 * Called by HTTP routes (apps/api) and MCP tools (apps/api/src/mcp).
 */
export interface Library {
  /** One page of a category in an order; `sort` defaults to newest first. */
  listVideos(
    userId: UserId,
    query: Omit<ListVideosQuery, "sort" | "dateField"> & {
      sort?: LibrarySort | undefined;
      dateField?: "added" | "transcribed" | undefined;
    },
  ): Promise<VideoPage>;
  /** How many videos each category holds, over the whole library. */
  libraryCategories(userId: UserId): Promise<LibraryCategories>;
  /** `listVideos` with a series' parts folded into one item (`listLibraryItems`). */
  listLibraryItems(userId: UserId, query: ListVideosQuery): Promise<LibraryItemsPage>;
  getSeries(userId: UserId, id: string): Promise<SeriesDetail>;
  regenerateSeriesOverview(userId: UserId, id: string): Promise<SeriesOverview>;
  renameSeries(userId: UserId, id: string, title: string): Promise<SeriesSummary>;
  getVideo(userId: UserId, id: string): Promise<VideoDetail>;
  submit(userId: UserId, request: CreateVideoRequest): Promise<CreateVideoResponse>;
  importFromExtension(userId: UserId, request: ImportRequest): Promise<CreateVideoResponse>;
  lookup(userId: UserId, pageUrl: string): Promise<VideoSummary | null>;
  /** A Bilibili video's parts and the person's video for each (`listBilibiliParts`). */
  bilibiliParts(userId: UserId, pageUrl: string): Promise<BilibiliParts>;
  /** Hands every part over at once (`importBilibiliParts`). */
  importBilibiliParts(userId: UserId, pageUrl: string): Promise<BilibiliPartsImport>;
  rename(userId: UserId, id: string, title: string): Promise<VideoSummary>;
  remove(userId: UserId, id: string): Promise<void>;
  retry(userId: UserId, id: string): Promise<VideoSummary>;
  transcript(userId: UserId, id: string, query: TranscriptQuery): Promise<TranscriptPage>;
  notes(userId: UserId, id: string): Promise<Notes>;
  editNotes(userId: UserId, id: string, request: UpdateNotesRequest): Promise<Notes>;
  regenerateNotes(userId: UserId, id: string): Promise<VideoSummary>;
  /**
   * `first`: which hits lead. Lines (the default) are evidence before names, what the MCP tool
   * promises; a person searching their library sees the videos named after the term first.
   */
  search(userId: UserId, query: SearchQuery, first?: "lines" | "titles"): Promise<SearchResult>;
}

/** Resolves a Bearer token of the given kind to its owner. Revoked, unknown or disabled-owner tokens give null. */
export interface TokenAuth {
  userForToken(kind: TokenKind, token: string): Promise<UserId | null>;
}

/**
 * One-time upload links as their owner (an MCP client acting for them) sees them; the page that
 * uploads through a link is served by the HTTP layer. Scoped to `userId` like `Library`: another
 * person's link id is `not_found`, exactly like a missing one.
 */
export interface UploadLinks {
  /**
   * Opens a link for one file. `code` is returned this once (only its hash is kept); the link is
   * `<origin>/u#<code>`. `limit_reached` while the owner already has too many open links.
   */
  create(
    userId: UserId,
    title: string | undefined,
  ): Promise<{ id: string; code: string; expiresAt: string }>;
  /** Its state and the video made through it (null until used, or once that video is deleted). */
  status(
    userId: UserId,
    id: string,
  ): Promise<{ state: UploadLinkState; expiresAt: string; videoId: string | null }>;
}
