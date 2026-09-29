import type { ImportRequest, Notes, Segment, VideoDetail, VideoSummary } from "@verbatim/contract";
import type { VideoPage } from "../capture/pages";
import type { CaptionTrack } from "../capture/youtube";
import type { Result } from "./api";

// Messages between the extension's own contexts. Web pages never reach these: without
// `externally_connectable` only the extension's popup, options page and content scripts can send.

/** Popup, options page and content scripts → background. */
export type BackgroundRequest =
  | { type: "tab_state"; tabId: number }
  | { type: "import_tab"; tabId: number }
  | { type: "open_panel"; tabId: number; videoId: string }
  | { type: "verify_connection" }
  | { type: "bridge_status" }
  | { type: "bridge_pair"; token: string }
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
};

export type BackgroundResponse = {
  tab_state: TabState;
  import_tab: Result<{ video: VideoSummary; reused: boolean }>;
  open_panel: Result<null>;
  verify_connection: Result<null>;
  bridge_status: { paired: boolean };
  bridge_pair: { ok: boolean };
  panel_video: Result<VideoDetail>;
  panel_transcript: Result<Segment[]>;
  panel_notes: Result<Notes | null>;
};

/** Background → the platform content script in a tab. */
export type ContentRequest =
  | { type: "capture"; youtube?: YoutubePlayer | null }
  | { type: "show_panel"; videoId: string; pageUrl: string; detailUrl: string }
  | { type: "reset" };

export type YoutubePlayer = { tracks: CaptionTrack[]; title: string; lengthSeconds: number };

export type CaptureResponse = Result<ImportRequest>;
