import type {
  ApiErrorCode,
  BilibiliParts,
  BilibiliPartsImport,
  ImportRequest,
  Notes,
  Segment,
  TextSoFar,
  VideoDetail,
  VideoSummary,
} from "@verbatim/contract";
import type { VideoPage } from "../capture/pages";
import type { CaptionTrack } from "../capture/youtube";
import type { Failure, Result } from "./api";
import type { Prefs } from "./prefs";
import type { UpdateStatus } from "./update";

// Messages between the extension's own contexts. Web pages never reach these: without
// `externally_connectable` only the extension's popup, options page and content scripts can send.

export type VideoAction = "retry" | "regenerate_notes";

/** Pages the background opens in a new tab; `options` is the extension's own settings page. */
export type PageTarget = "detail" | "settings" | "connect" | "library" | "options";

/**
 * How far handing a page over has got: `reading` the captions or the audio address from the page,
 * then `sent` to the server, whose answer is awaited. `startedAt` is when it began (epoch ms).
 */
export type ImportStage = "reading" | "sent";
export type ImportProgress = { stage: ImportStage; startedAt: number };

/**
 * Popup, options page and content scripts → background. `page_*`, `import_join` and `panel_*` come
 * from the top-frame content script of a video tab and act on that tab; `tab_state`, `open_panel`,
 * `verify_connection` and `update_*` come from the extension's own pages. A request that carries a
 * `requestId` can be dropped with `cancel` while it is on its way to the server.
 */
export type BackgroundRequest =
  | { type: "tab_state"; tabId: number }
  /**
   * From the popup, right after the person granted the site's host permission: turn Verbatim on
   * for the 小鹅通 shop on its own domain that the tab shows (the background reads which shop from
   * the page itself), then open the panel there when the page is a lesson or a course.
   */
  | { type: "xiaoe_enable"; tabId: number }
  | { type: "open_panel"; tabId: number }
  | { type: "verify_connection" }
  | { type: "update_status" }
  | { type: "update_check" }
  | { type: "bridge_status" }
  | { type: "bridge_pair"; token: string }
  | { type: "page_state"; requestId?: string }
  /** `fresh`: over a video that failed — audio addresses the page offered before are not reused. */
  | { type: "page_import"; fresh?: boolean }
  /** The import already under way for this page, if any. Never starts one. */
  | { type: "import_join" }
  | { type: "cancel"; requestIds: string[] }
  | { type: "video_action"; videoId: string; action: VideoAction }
  /** `category`: for `library`, the one to show (a hashtag such as `#四级单词`). */
  | { type: "open_page"; target: PageTarget; videoId?: string; category?: string }
  | { type: "prefs_get" }
  | { type: "prefs_set"; prefs: Partial<Prefs> }
  | { type: "panel_video"; videoId: string; requestId?: string }
  /** `revision`: the one the panel knows of, so the answer can be kept by the browser; or null. */
  | { type: "panel_transcript"; videoId: string; revision: number | null; requestId?: string }
  | { type: "panel_notes"; videoId: string; requestId?: string }
  /** What the running transcription has recognised after `after` (`TextSoFarQuery`). */
  | { type: "panel_so_far"; videoId: string; after: number; requestId?: string }
  /**
   * From the content script on a course page, for one lesson: is it in Verbatim, and hand it
   * over. 学丞: the lesson's video address (`capture/xuecheng.ts` `LESSON_VIDEO`), as a link.
   * 小鹅通: the lesson's stable address (core's `xiaoeLessonUrl`), with its signed MP3 (`media`);
   * a live lesson's (`xiaoeLiveUrl`), with its replay playlists (`mediaUrl`, `backupMediaUrls`).
   */
  | { type: "course_lookup"; pageUrl: string }
  /**
   * From the content script on a Bilibili video page, about the video it shows (`pageUrl`, any of
   * its parts; `background/parts-gate.ts`): how many parts the page's own video record lists (read
   * from Bilibili in the page, no Verbatim request), the parts as Verbatim has them, and handing
   * them all over.
   */
  | { type: "bilibili_part_count"; pageUrl: string }
  | { type: "bilibili_parts"; pageUrl: string; requestId?: string }
  | { type: "bilibili_parts_import"; pageUrl: string }
  /**
   * Clicked a part in the 选集 list: the page reloads at that part, and its panel is to open there
   * (`bilibili_landed`, asked once as the page starts; a one-time note that runs out in 30 s).
   */
  | { type: "bilibili_jump"; pageUrl: string }
  | { type: "bilibili_landed" }
  | {
      type: "course_import";
      request: Extract<ImportRequest, { kind: "link" }> | Extract<ImportRequest, { kind: "media" }>;
    };

export type TabState = {
  serverOrigin: string;
  paired: boolean;
  page: VideoPage | null;
  /** A page that plays one video on a supported site, of a kind the extension cannot take yet. */
  unsupported: VideoPage["platform"] | null;
  /** The import under way for this page, if any. */
  importing: ImportProgress | null;
  video: VideoSummary | null;
  /** Set when the lookup itself failed (server unreachable, token revoked…). */
  problem: string | null;
  /** Why, when the server said: `unauthorized` asks for connecting again. */
  problemCode: ApiErrorCode | null;
  /** The lookup got no answer to trust and is worth making again. */
  problemTransient: Failure["transient"] | null;
  /** A newer extension version the server offers, from the last update check. */
  newVersion: string | null;
  /**
   * For the popup only: the host of a 小鹅通 shop's own domain that Verbatim is not turned on for
   * yet (the page names a shop and loads 小鹅通's scripts). Absent or null everywhere else.
   */
  xiaoeSite?: string | null;
};

/**
 * `sent`: what was handed over (`ImportRequest.kind`). `segments`: after a captions import, the
 * transcript exactly as the server stored it — the extension has just sent it, so the panel shows
 * it without reading it back.
 */
export type Imported = Result<{
  video: VideoSummary;
  reused: boolean;
  sent: ImportRequest["kind"];
  segments?: Segment[];
}>;

export type BackgroundResponse = {
  tab_state: TabState;
  /** `panel`: the page is a lesson or a course and its panel opened. */
  xiaoe_enable: Result<{ panel: boolean }>;
  open_panel: Result<null>;
  verify_connection: Result<null>;
  update_status: UpdateStatus;
  update_check: UpdateStatus;
  bridge_status: { paired: boolean };
  bridge_pair: { ok: boolean };
  page_state: TabState;
  page_import: Imported;
  import_join: Imported | null;
  cancel: null;
  video_action: Result<VideoSummary>;
  open_page: Result<null>;
  prefs_get: Prefs;
  prefs_set: Prefs;
  panel_video: Result<VideoDetail>;
  panel_transcript: Result<{ segments: Segment[]; revision: number | null }>;
  panel_notes: Result<Notes | null>;
  panel_so_far: Result<TextSoFar>;
  course_lookup: Result<VideoSummary | null>;
  course_import: Result<{ video: VideoSummary; reused: boolean }>;
  /** `parts`: null when the page's record could not be read. */
  bilibili_part_count: { parts: number | null };
  bilibili_parts: Result<BilibiliParts>;
  bilibili_parts_import: Result<BilibiliPartsImport>;
  bilibili_jump: null;
  bilibili_landed: { open: boolean };
};

/**
 * Background → the platform content script in a tab. `toggle_panel` and `open_panel` answer
 * `Result<null>`, `capture` a `CaptureResponse`; the rest are notices without an answer.
 */
export type ContentRequest =
  /** `fresh`: do not offer an audio address this page has offered before. */
  | { type: "capture"; youtube?: YoutubePlayer | null; fresh?: boolean }
  /** The server turned down the audio address this page gave: it must not be offered again. */
  | { type: "capture_refused" }
  | { type: "import_stage"; pageUrl: string; progress: ImportProgress }
  /** The tab's address changed without a reload. */
  | { type: "url_changed" }
  | { type: "toggle_panel" }
  | { type: "open_panel" }
  | { type: "prefs_changed"; prefs: Prefs }
  | { type: "reset" };

export type YoutubePlayer = { tracks: CaptionTrack[]; title: string; lengthSeconds: number };

export type CaptureResponse = Result<ImportRequest>;
