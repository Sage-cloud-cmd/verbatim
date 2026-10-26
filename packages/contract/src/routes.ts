import { z } from "zod";
import {
  AdminUser,
  AdminUserList,
  CreateTokenRequest,
  CreateTokenResponse,
  CreateUserRequest,
  Health,
  Limits,
  Me,
  MediaCleared,
  ModelList,
  MyStorage,
  ProviderDraft,
  ProviderModelsRequest,
  ProviderSettings,
  ProviderSlot,
  ProviderTestResult,
  SetPasswordRequest,
  SystemStatus,
  TokenList,
  UpdateSiteSettingsRequest,
  UpdateUserRequest,
} from "./account";
import { Id } from "./common";
import {
  BilibiliParts,
  BilibiliPartsImport,
  BilibiliPartsQuery,
  ImportRequest,
  LookupQuery,
  LookupResponse,
} from "./imports";
import {
  CreateUploadRequest,
  CreateUploadResponse,
  CreateVideoRequest,
  CreateVideoResponse,
  ExportQuery,
  LibraryCategories,
  LibraryItemsPage,
  ListVideosQuery,
  Notes,
  PatchSeriesRequest,
  PatchVideoRequest,
  SearchQuery,
  SearchResult,
  SeriesDetail,
  SeriesOverview,
  SeriesSummary,
  TextSoFar,
  TextSoFarQuery,
  TranscriptPage,
  TranscriptQuery,
  UpdateNotesRequest,
  UploadLinkInfo,
  UploadLinkVideoRequest,
  VideoDetail,
  VideoPage,
  VideoSummary,
} from "./library";

/**
 * Who may call a route.
 * `session`: signed-in person (cookie). `admin`: session with role admin.
 * `extension`: `Authorization: Bearer <extension token>`.
 * `session_or_extension`: either; used by what the extension's in-page panel needs: reading a
 *   video, its transcript and notes, and transcribing again or regenerating notes after a failure;
 *   and a Bilibili video's parts, read and handed over all at once.
 * `upload_link`: an open upload link's code in `UPLOAD_LINK_HEADER`; acts as the link's owner for
 *   the upload-link routes only, and never for more than the one video the link may make.
 * Sign-in, sign-out and password change are Better Auth's own endpoints under `/api/auth/*`
 * and are not listed here. They fail as `{ code, message }`; two codes are ours, with a Chinese
 * `message` to show as it is: `TOO_MANY_ATTEMPTS` (429, with `Retry-After`) while sign-in is
 * paused for an account after repeated failures, and `PASSWORD_TOO_WEAK` (400) for a new
 * password that is too easy to guess.
 *
 * Sign-in also answers `PASSWORD_TOO_WEAK`, as 403, when the password given is the right one but
 * is itself too easy to guess (it was set before new passwords were checked). No session is
 * made. The person replaces it, signed out, at one more endpoint of ours:
 * `POST /api/auth/replace-weak-password` with `{ email, password, newPassword }` → `{ ok: true }`,
 * after which they sign in with the new password. It fails like sign-in does for a wrong
 * password or a paused account, and with `PASSWORD_TOO_WEAK` (400) for a weak new password.
 * Its other refusals carry a `message` of ours too: `VALIDATION_ERROR` (400) for a missing field,
 * a new password of the wrong length, or a current password that is not weak; and
 * `TOO_MANY_ATTEMPTS` (429) when one address asks too often.
 */
export type Access =
  | "public"
  | "session"
  | "admin"
  | "extension"
  | "session_or_extension"
  | "upload_link";

/**
 * `json`: body is `response` as JSON. `empty`: 204.
 * `file`: a download with Content-Disposition. `stream`: media bytes with Range support.
 * `raw`: the request body is raw bytes, not JSON.
 */
export type RouteDef = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: `/api/${string}`;
  access: Access;
  params?: z.ZodObject;
  query?: z.ZodObject;
  body?: z.ZodType | "raw";
  response: z.ZodType | "empty" | "file" | "stream";
};

const route = <const R extends RouteDef>(r: R) => r;
const IdParams = z.object({ id: Id });
const SlotParams = z.object({ slot: ProviderSlot });

export const routes = {
  health: route({ method: "GET", path: "/api/health", access: "public", response: Health }),
  limits: route({ method: "GET", path: "/api/limits", access: "session", response: Limits }),
  me: route({ method: "GET", path: "/api/me", access: "session", response: Me }),
  /** What the person's videos take on the server, and how long audio stays (set by an admin). */
  myStorage: route({
    method: "GET",
    path: "/api/me/storage",
    access: "session",
    response: MyStorage,
  }),
  /** Deletes all of the person's kept audio (text, notes and covers stay). */
  clearMyMedia: route({
    method: "DELETE",
    path: "/api/me/media",
    access: "session",
    response: MediaCleared,
  }),

  listVideos: route({
    method: "GET",
    path: "/api/videos",
    access: "session",
    query: ListVideosQuery,
    response: VideoPage,
  }),
  /** The library page's list: `listVideos` with a series' parts folded into one item (`LibraryItemsPage`). */
  listLibraryItems: route({
    method: "GET",
    path: "/api/library/items",
    access: "session",
    query: ListVideosQuery,
    response: LibraryItemsPage,
  }),
  /** A series with its parts in order and their notes; another person's is `not_found`. */
  getSeries: route({
    method: "GET",
    path: "/api/series/:id",
    access: "session",
    params: IdParams,
    response: SeriesDetail,
  }),
  /**
   * Writes the series' overview again now, from its parts' notes as they are. `conflict` while no
   * part has notes; with no LLM set up the answer says so (`state: "none"`).
   */
  renameSeries: route({
    method: "PATCH",
    path: "/api/series/:id",
    access: "session",
    params: IdParams,
    body: PatchSeriesRequest,
    response: SeriesSummary,
  }),
  regenerateSeriesOverview: route({
    method: "POST",
    path: "/api/series/:id/overview",
    access: "session",
    params: IdParams,
    response: SeriesOverview,
  }),
  /** Every part's transcript in order, as one file (`exportVideo`'s formats); `conflict` while none has one. */
  exportSeries: route({
    method: "GET",
    path: "/api/series/:id/export",
    access: "session",
    params: IdParams,
    query: ExportQuery,
    response: "file",
  }),
  libraryCategories: route({
    method: "GET",
    path: "/api/library/categories",
    access: "session",
    response: LibraryCategories,
  }),
  createVideo: route({
    method: "POST",
    path: "/api/videos",
    access: "session",
    body: CreateVideoRequest,
    response: CreateVideoResponse,
  }),
  getVideo: route({
    method: "GET",
    path: "/api/videos/:id",
    access: "session_or_extension",
    params: IdParams,
    response: VideoDetail,
  }),
  patchVideo: route({
    method: "PATCH",
    path: "/api/videos/:id",
    access: "session",
    params: IdParams,
    body: PatchVideoRequest,
    response: VideoSummary,
  }),
  deleteVideo: route({
    method: "DELETE",
    path: "/api/videos/:id",
    access: "session",
    params: IdParams,
    response: "empty",
  }),
  /**
   * Transcribe again: a failed transcript, or a finished one (to pick up a better recogniser, such
   * as speakers told apart). Fails with `conflict` while transcription is under way, or when the
   * audio can no longer be fetched.
   */
  retryVideo: route({
    method: "POST",
    path: "/api/videos/:id/retry",
    access: "session_or_extension",
    params: IdParams,
    response: VideoSummary,
  }),
  getTranscript: route({
    method: "GET",
    path: "/api/videos/:id/transcript",
    access: "session_or_extension",
    params: IdParams,
    query: TranscriptQuery,
    response: TranscriptPage,
  }),
  /**
   * What a running transcription has recognised so far, to read while the rest is still out (see
   * `TextSoFar`). Empty, not an error, whenever there is none: the video is queued, finished or
   * failed, or nothing has come back yet.
   */
  getTextSoFar: route({
    method: "GET",
    path: "/api/videos/:id/transcript/so-far",
    access: "session_or_extension",
    params: IdParams,
    query: TextSoFarQuery,
    response: TextSoFar,
  }),
  /** Fails with `conflict` while there is no transcript to export. */
  exportVideo: route({
    method: "GET",
    path: "/api/videos/:id/export",
    access: "session",
    params: IdParams,
    query: ExportQuery,
    response: "file",
  }),
  getMedia: route({
    method: "GET",
    path: "/api/videos/:id/media",
    access: "session",
    params: IdParams,
    response: "stream",
  }),
  /**
   * Deletes one video's kept audio (text, notes and cover stay). `conflict` while it is being
   * transcribed; clearing a video without audio frees nothing and succeeds.
   */
  deleteVideoMedia: route({
    method: "DELETE",
    path: "/api/videos/:id/media",
    access: "session",
    params: IdParams,
    response: MediaCleared,
  }),
  /** The cover as JPEG; `not_found` while there is none. Cached for good: its URL changes with it. */
  getCover: route({
    method: "GET",
    path: "/api/videos/:id/cover",
    access: "session",
    params: IdParams,
    response: "stream",
  }),
  /** `not_found` while the video has no notes yet. */
  getNotes: route({
    method: "GET",
    path: "/api/videos/:id/notes",
    access: "session_or_extension",
    params: IdParams,
    response: Notes,
  }),
  updateNotes: route({
    method: "PUT",
    path: "/api/videos/:id/notes",
    access: "session",
    params: IdParams,
    body: UpdateNotesRequest,
    response: Notes,
  }),
  /** Queue a fresh AI version. `conflict` while the transcript is not ready or no LLM is configured. */
  regenerateNotes: route({
    method: "POST",
    path: "/api/videos/:id/notes/regenerate",
    access: "session_or_extension",
    params: IdParams,
    response: VideoSummary,
  }),
  search: route({
    method: "GET",
    path: "/api/search",
    access: "session",
    query: SearchQuery,
    response: SearchResult,
  }),

  createUpload: route({
    method: "POST",
    path: "/api/uploads",
    access: "session",
    body: CreateUploadRequest,
    response: CreateUploadResponse,
  }),
  putUpload: route({
    method: "PUT",
    path: "/api/uploads/:id",
    access: "session",
    params: IdParams,
    body: "raw",
    response: "empty",
  }),

  // An upload link (see `UploadLinkInfo`). The info route also answers for a used or expired
  // link, so the page can say so; the others need it open. The PUT path sits under
  // `/api/uploads/` so the proxy's large-body limit applies to it as well.
  uploadLinkInfo: route({
    method: "GET",
    path: "/api/upload-link",
    access: "upload_link",
    response: UploadLinkInfo,
  }),
  uploadLinkCreateUpload: route({
    method: "POST",
    path: "/api/upload-link/uploads",
    access: "upload_link",
    body: CreateUploadRequest,
    response: CreateUploadResponse,
  }),
  uploadLinkPutUpload: route({
    method: "PUT",
    path: "/api/uploads/by-link/:id",
    access: "upload_link",
    params: IdParams,
    body: "raw",
    response: "empty",
  }),
  uploadLinkCreateVideo: route({
    method: "POST",
    path: "/api/upload-link/video",
    access: "upload_link",
    body: UploadLinkVideoRequest,
    response: UploadLinkInfo,
  }),

  /**
   * Answers as soon as the video exists, whatever was handed over: audio the server still has to
   * download (`media`) comes back as a video in `fetching`, never as a request that waits for it.
   * A page already in the library comes back as it is (`reused`), unless its transcript failed.
   */
  createImport: route({
    method: "POST",
    path: "/api/imports",
    access: "extension",
    body: ImportRequest,
    response: CreateVideoResponse,
  }),
  lookupImport: route({
    method: "GET",
    path: "/api/imports/lookup",
    access: "extension",
    query: LookupQuery,
    response: LookupResponse,
  }),
  /**
   * A Bilibili video's parts (分 P) and which of them the person has. `unsupported_source` for an
   * address that is not a Bilibili video (a bangumi episode included); Bilibili refusing or
   * unreachable is `unsupported_source` too, with its reason as the message.
   */
  listBilibiliParts: route({
    method: "GET",
    path: "/api/bilibili/parts",
    access: "session_or_extension",
    query: BilibiliPartsQuery,
    response: BilibiliParts,
  }),
  /** Hands every part of a Bilibili video over at once (see `BilibiliPartsImport`). */
  importBilibiliParts: route({
    method: "POST",
    path: "/api/bilibili/parts",
    access: "session_or_extension",
    body: BilibiliPartsQuery,
    response: BilibiliPartsImport,
  }),

  getProviders: route({
    method: "GET",
    path: "/api/settings/providers",
    access: "session",
    response: ProviderSettings,
  }),
  putProvider: route({
    method: "PUT",
    path: "/api/settings/providers/:slot",
    access: "session",
    params: SlotParams,
    body: ProviderDraft,
    response: ProviderSettings,
  }),
  deleteProvider: route({
    method: "DELETE",
    path: "/api/settings/providers/:slot",
    access: "session",
    params: SlotParams,
    response: ProviderSettings,
  }),
  /**
   * Swaps the two speech slots (先用 ⇄ 兜底), keys included, in one write. Needs both filled;
   * otherwise `validation_failed`.
   */
  swapSpeechProviders: route({
    method: "POST",
    path: "/api/settings/providers/swap-speech",
    access: "session",
    response: ProviderSettings,
  }),
  testProvider: route({
    method: "POST",
    path: "/api/settings/providers/:slot/test",
    access: "session",
    params: SlotParams,
    body: ProviderDraft,
    response: ProviderTestResult,
  }),
  listProviderModels: route({
    method: "POST",
    path: "/api/settings/providers/:slot/models",
    access: "session",
    params: SlotParams,
    body: ProviderModelsRequest,
    response: ModelList,
  }),

  listTokens: route({ method: "GET", path: "/api/tokens", access: "session", response: TokenList }),
  createToken: route({
    method: "POST",
    path: "/api/tokens",
    access: "session",
    body: CreateTokenRequest,
    response: CreateTokenResponse,
  }),
  deleteToken: route({
    method: "DELETE",
    path: "/api/tokens/:id",
    access: "session",
    params: IdParams,
    response: "empty",
  }),

  listUsers: route({
    method: "GET",
    path: "/api/admin/users",
    access: "admin",
    response: AdminUserList,
  }),
  /**
   * `conflict` when the email already has an account; `validation_failed` when the password is
   * too easy to guess (core's `passwordWeakness`), as for `setUserPassword`.
   */
  createUser: route({
    method: "POST",
    path: "/api/admin/users",
    access: "admin",
    body: CreateUserRequest,
    response: AdminUser,
  }),
  /** `conflict` when disabling yourself or demoting / disabling the last active admin. */
  updateUser: route({
    method: "PATCH",
    path: "/api/admin/users/:id",
    access: "admin",
    params: IdParams,
    body: UpdateUserRequest,
    response: AdminUser,
  }),
  setUserPassword: route({
    method: "POST",
    path: "/api/admin/users/:id/password",
    access: "admin",
    params: IdParams,
    body: SetPasswordRequest,
    response: "empty",
  }),
  /** `conflict` when deleting yourself or the last active admin. */
  deleteUser: route({
    method: "DELETE",
    path: "/api/admin/users/:id",
    access: "admin",
    params: IdParams,
    response: "empty",
  }),
  systemStatus: route({
    method: "GET",
    path: "/api/admin/system",
    access: "admin",
    response: SystemStatus,
  }),
  /** Site-wide settings; shortening retention deletes older audio at the next hourly cleanup. */
  updateSiteSettings: route({
    method: "PUT",
    path: "/api/admin/settings",
    access: "admin",
    body: UpdateSiteSettingsRequest,
    response: SystemStatus,
  }),
  /** Deletes one person's kept audio. `not_found` for an unknown person. */
  clearUserMedia: route({
    method: "DELETE",
    path: "/api/admin/users/:id/media",
    access: "admin",
    params: IdParams,
    response: MediaCleared,
  }),
  /** Deletes everyone's kept audio. */
  clearAllMedia: route({
    method: "DELETE",
    path: "/api/admin/media",
    access: "admin",
    response: MediaCleared,
  }),
} as const satisfies Record<string, RouteDef>;

export type Routes = typeof routes;
export type RouteName = keyof Routes;
