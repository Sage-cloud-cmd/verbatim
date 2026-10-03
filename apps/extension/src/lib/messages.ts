import type {
  ApiErrorCode,
  ImportRequest,
  Notes,
  Segment,
  VideoDetail,
  VideoSummary,
} from "@verbatim/contract";
import type { VideoPage } from "../capture/pages";
import type { CaptionTrack } from "../capture/youtube";
import type { Result } from "./api";
import type { Prefs } from "./prefs";
import type { UpdateStatus } from "./update";

// Messages between the extension's own contexts. Web pages never reach these: without
// `externally_connectable` only the extension's popup, options page and content scripts can send.

export type VideoAction = "retry" | "regenerate_notes";

/** Pages the background opens in a new tab; `options` is the extension's own settings page. */
export type PageTarget = "detail" | "settings" | "connect" | "library" | "options";

/**
 * Popup, options page and content scripts → background. `page_*` and `panel_*` come from the
 * top-frame content script of a video tab and act on that tab; `tab_state`, `open_panel`,
 * `verify_connection` and `update_*` come from the extension's own pages.
 */
export type BackgroundRequest =
  | { type: "tab_state"; tabId: number }
  | { type: "open_panel"; tabId: number }
  | { type: "verify_connection" }
  | { type: "update_status" }
  | { type: "update_check" }
  | { type: "bridge_status" }
  | { type: "bridge_pair"; token: string }
  | { type: "page_state" }
  | { type: "page_import" }
  | { type: "video_action"; videoId: string; action: VideoAction }
  | { type: "open_page"; target: PageTarget; videoId?: string }
  | { type: "prefs_get" }
  | { type: "prefs_set"; prefs: Partial<Prefs> }
  | { type: "panel_video"; videoId: string }
  | { type: "panel_transcript"; videoId: string }
  | { type: "panel_notes"; videoId: string };

export type TabState = {
  serverOrigin: string;
  paired: boolean;
  page: VideoPage | null;
  importing: boolean;
  video: VideoSummary | null;
  /** Set when the lookup itself failed (server unreachable, token revoked…). */
  problem: string | null;
  /** Why, when the server said: `unauthorized` asks for connecting again. */
  problemCode: ApiErrorCode | null;
  /** A newer extension version the server offers, from the last update check. */
  newVersion: string | null;
};

export type Imported = Result<{ video: VideoSummary; reused: boolean }>;

export type BackgroundResponse = {
  tab_state: TabState;
  open_panel: Result<null>;
  verify_connection: Result<null>;
  update_status: UpdateStatus;
  update_check: UpdateStatus;
  bridge_status: { paired: boolean };
  bridge_pair: { ok: boolean };
  page_state: TabState;
  page_import: Imported;
  video_action: Result<VideoSummary>;
  open_page: Result<null>;
  prefs_get: Prefs;
  prefs_set: Prefs;
  panel_video: Result<VideoDetail>;
  panel_transcript: Result<Segment[]>;
  panel_notes: Result<Notes | null>;
};

/** Background → the platform content script in a tab. `toggle_panel` and `open_panel` answer `Result<null>`. */
export type ContentRequest =
  | { type: "capture"; youtube?: YoutubePlayer | null }
  | { type: "toggle_panel" }
  | { type: "open_panel" }
  | { type: "prefs_changed"; prefs: Prefs }
  | { type: "reset" };

export type YoutubePlayer = { tracks: CaptionTrack[]; title: string; lengthSeconds: number };

export type CaptureResponse = Result<ImportRequest>;
