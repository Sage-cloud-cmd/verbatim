import type {
  ApiErrorCode,
  CreateVideoRequest,
  CreateVideoResponse,
  ImportRequest,
  LibraryCategories,
  LibraryCategory,
  LibrarySort,
  Notes,
  NotesVersionDetail,
  NotesVersionList,
  SearchQuery,
  SearchResult,
  TokenKind,
  TranscriptPage,
  TranscriptQuery,
  UpdateNotesRequest,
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
    query: {
      cursor?: string | undefined;
      limit: number;
      category?: LibraryCategory | undefined;
      sort?: LibrarySort | undefined;
    },
  ): Promise<VideoPage>;
  /** How many videos each category holds, over the whole library. */
  libraryCategories(userId: UserId): Promise<LibraryCategories>;
  getVideo(userId: UserId, id: string): Promise<VideoDetail>;
  submit(userId: UserId, request: CreateVideoRequest): Promise<CreateVideoResponse>;
  importFromExtension(userId: UserId, request: ImportRequest): Promise<CreateVideoResponse>;
  lookup(userId: UserId, pageUrl: string): Promise<VideoSummary | null>;
  rename(userId: UserId, id: string, title: string): Promise<VideoSummary>;
  remove(userId: UserId, id: string): Promise<void>;
  retry(userId: UserId, id: string): Promise<VideoSummary>;
  transcript(userId: UserId, id: string, query: TranscriptQuery): Promise<TranscriptPage>;
  notes(userId: UserId, id: string): Promise<Notes>;
  editNotes(userId: UserId, id: string, request: UpdateNotesRequest): Promise<Notes>;
  /** Earlier versions of the notes, newest first. */
  notesVersions(userId: UserId, id: string): Promise<NotesVersionList>;
  notesVersion(userId: UserId, id: string, revision: number): Promise<NotesVersionDetail>;
  regenerateNotes(userId: UserId, id: string): Promise<VideoSummary>;
  search(userId: UserId, query: SearchQuery): Promise<SearchResult>;
}

/** Resolves a Bearer token of the given kind to its owner. Revoked, unknown or disabled-owner tokens give null. */
export interface TokenAuth {
  userForToken(kind: TokenKind, token: string): Promise<UserId | null>;
}
