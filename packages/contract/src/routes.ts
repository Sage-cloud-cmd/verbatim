import { z } from "zod";
import {
  AcceptInviteRequest,
  AcceptInviteResponse,
  AdminDeepTutor,
  AdminInvite,
  AdminInviteList,
  AdminUser,
  AdminUserList,
  CreateInviteRequest,
  CreateTokenRequest,
  CreateTokenResponse,
  CreateUserRequest,
  DeepTutorStatus,
  Health,
  InviteInfo,
  Limits,
  Me,
  MediaCleared,
  ModelList,
  MyStorage,
  OpenDeepTutorRequest,
  OpenDeepTutorResponse,
  ProviderDraft,
  ProviderModelsRequest,
  ProviderSettings,
  ProviderSlot,
  ProviderTestResult,
  SetPasswordRequest,
  Sponsorship,
  SystemStatus,
  TokenList,
  UpdateSiteSettingsRequest,
  UpdateSponsorshipRequest,
  UpdateUserRequest,
} from "./account";
import { Id } from "./common";
import { ImportRequest, LookupQuery, LookupResponse } from "./imports";
import {
  CreateUploadRequest,
  CreateUploadResponse,
  CreateVideoRequest,
  CreateVideoResponse,
  ExportQuery,
  LibraryCategories,
  ListVideosQuery,
  Notes,
  PatchVideoRequest,
  SearchQuery,
  SearchResult,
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
 *   video, its transcript and notes, and transcribing again or regenerating notes after a failure.
 * `upload_link`: an open upload link's code in `UPLOAD_LINK_HEADER`; acts as the link's owner for
 *   the upload-link routes only, and never for more than the one video the link may make.
 * `invite`: an invitation's code in `INVITE_HEADER`, for the two join routes only. Reading one
 *   answers for any state; accepting needs it open.
 * Sign-in, sign-out and password change are Better Auth's own endpoints under `/api/auth/*`
 * and are not listed here.
 */
export type Access =
  | "public"
  | "session"
  | "admin"
  | "extension"
  | "session_or_extension"
  | "upload_link"
  | "invite";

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
  /** `conflict` when the email already has an account. */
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

  // Invitations (see `InviteInfo`). `acceptInvite` creates the account, counts one use and signs
  // the browser in; an email that already has an account is `conflict` and uses nothing.
  getInvite: route({ method: "GET", path: "/api/invite", access: "invite", response: InviteInfo }),
  acceptInvite: route({
    method: "POST",
    path: "/api/invite/accept",
    access: "invite",
    body: AcceptInviteRequest,
    response: AcceptInviteResponse,
  }),
  listInvites: route({
    method: "GET",
    path: "/api/admin/invites",
    access: "admin",
    response: AdminInviteList,
  }),
  createInvite: route({
    method: "POST",
    path: "/api/admin/invites",
    access: "admin",
    body: CreateInviteRequest,
    response: AdminInvite,
  }),
  /** Stops an invitation; accounts already made through it stay. */
  revokeInvite: route({
    method: "DELETE",
    path: "/api/admin/invites/:id",
    access: "admin",
    params: IdParams,
    response: "empty",
  }),

  // DeepTutor (see `DeepTutorStatus`). `openDeepTutor` makes the person's DeepTutor account on
  // first use, then returns a one-time sign-in link; `unavailable` when DeepTutor cannot be
  // reached or is not connected.
  deeptutorStatus: route({
    method: "GET",
    path: "/api/deeptutor",
    access: "session",
    response: DeepTutorStatus,
  }),
  openDeepTutor: route({
    method: "POST",
    path: "/api/deeptutor/open",
    access: "session",
    body: OpenDeepTutorRequest,
    response: OpenDeepTutorResponse,
  }),
  adminDeepTutor: route({
    method: "GET",
    path: "/api/admin/deeptutor",
    access: "admin",
    response: AdminDeepTutor,
  }),
  /** Sets one person's DeepTutor account up again (new password, models, MCP token). */
  repairUserDeepTutor: route({
    method: "POST",
    path: "/api/admin/users/:id/deeptutor",
    access: "admin",
    params: IdParams,
    response: AdminUser,
  }),

  // Lending the site's keys (see `Sponsorship`).
  getSponsorship: route({
    method: "GET",
    path: "/api/admin/sponsorship",
    access: "admin",
    response: Sponsorship,
  }),
  updateSponsorship: route({
    method: "PUT",
    path: "/api/admin/sponsorship",
    access: "admin",
    body: UpdateSponsorshipRequest,
    response: Sponsorship,
  }),
} as const satisfies Record<string, RouteDef>;

export type Routes = typeof routes;
export type RouteName = keyof Routes;
