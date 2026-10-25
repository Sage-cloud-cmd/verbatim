import type { Notes, Segment, VideoDetail, VideoSummary } from "@verbatim/contract";
import { groupParagraphs, type Paragraph } from "@verbatim/core";
import type { VideoPage } from "../capture/pages";
import { NO_ANSWER, type Problem, problemOf } from "../lib/labels";
import type { Imported, ImportProgress, TabState, VideoAction } from "../lib/messages";
import { DEFAULT_PREFS, type Prefs } from "../lib/prefs";
import {
  BUSY_MS,
  type Clock,
  createRefresher,
  IDLE_MS,
  nextRefreshDelay,
  notesDue,
  retryDelay,
  SO_FAR_MS,
  transcriptDue,
  transcriptRevision,
} from "../lib/refresh";
import { type Call, readPrefs, StaleExtension } from "./link";
import { type Busy, defaultTab, type PanelTab } from "./model";
import { foldTextSoFar, type TextSoFarHeld } from "./so-far";

// What the launcher and the panel know about the page's video, and when they ask the server
// again. No DOM here: the panel draws `state` whenever `changed` is called.

export type SessionState = {
  page: VideoPage | null;
  prefs: Prefs;
  /** False until the stored preferences have been read: the launcher may be switched off. */
  prefsKnown: boolean;
  open: boolean;
  /** The extension was reloaded under this page; nothing works until the page is. */
  stale: boolean;
  /** The page's last lookup; null until the first one answers. */
  tab: TabState | null;
  /** Why the last lookup or status read failed; null once one succeeds. */
  problem: Problem | null;
  /** From the last lookup; kept while the page moves between videos. */
  newVersion: string | null;
  /**
   * The page's video. Its `VideoSummary` fields are always what the server last said; the rest
   * are placeholders until the full record has been read (`videoRead`).
   */
  video: VideoDetail | null;
  videoRead: boolean;
  /** Null until the transcript has been read. */
  paragraphs: Paragraph[] | null;
  shownRevision: number | null;
  /**
   * While the video is transcribed for the first time, what has been recognised so far, to read
   * in the meantime (`TextSoFar`); null when there is none. It gives way to the transcript the
   * moment that has been read, and goes with the attempt that made it.
   */
  soFar: {
    paragraphs: Paragraph[];
    coveredMs: number;
    durationMs: number | null;
    /** The transcript is stored and on its way: the text so far stays until it is read. */
    transcriptRevision: number | null;
    /** Changes whenever the sentences do. */
    seq: number;
  } | null;
  transcriptProblem: Problem | null;
  notes: Notes | null;
  notesProblem: Problem | null;
  busy: Busy;
  /** How far handing the page over has got, while it is under way. */
  importing: ImportProgress | null;
  actionError: { action: Exclude<Busy, null>; message: string } | null;
  /** The tab shown for this video: chosen once, then the person's. */
  tabChoice: PanelTab | null;
};

export type SessionDeps = {
  call: Call;
  clock: Clock;
  /** The page's address right now, as a supported video page or null. */
  page: () => VideoPage | null;
  visible: () => boolean;
  /** Something the launcher or the panel shows may have changed. */
  changed: () => void;
};

/** Only `VideoSummary` fields are known from a lookup or an import; the rest arrive with the record. */
function provisionalDetail(video: VideoSummary): VideoDetail {
  return {
    ...video,
    language: null,
    transcriptInfo: null,
    media: { available: false, expiresAt: null },
    // Known once the record is read; until then the panel offers no 「重新转录」 it might have to refuse.
    transcribeAgain: false,
    notesDraft: null,
    notesThinking: null,
  };
}

/** One kind of read (transcript, notes) and how its last attempts went. */
type Load = { inflight: boolean; failures: number; notBefore: number };
const idleLoad = (): Load => ({ inflight: false, failures: 0, notBefore: 0 });

/**
 * One state for the launcher and the panel. The page's lookup keeps the launcher current; while
 * the panel is open the video's record is polled by the shared policy (`lib/refresh.ts`), and the
 * transcript and the notes are read beside it, each on its own: nothing on screen waits for a
 * request it does not need. Everything goes through the background worker.
 */
export function createSession(deps: SessionDeps) {
  const s: SessionState = {
    page: deps.page(),
    prefs: DEFAULT_PREFS,
    prefsKnown: false,
    open: false,
    stale: false,
    tab: null,
    problem: null,
    newVersion: null,
    video: null,
    videoRead: false,
    paragraphs: null,
    shownRevision: null,
    soFar: null,
    transcriptProblem: null,
    notes: null,
    notesProblem: null,
    busy: null,
    importing: null,
    actionError: null,
    tabChoice: null,
  };

  /** Bumped whenever the page shows another video: answers for the previous one are dropped. */
  let generation = 0;
  /** Aborted with the generation: the old video's reads stop on their way to the server too. */
  let dropped = new AbortController();
  /**
   * Bumped whenever an import or an action ends. A status answer asked for before that describes
   * the video as it was — it would undo what the action's own answer just said — so it is
   * thrown away and asked for again.
   */
  let writes = 0;
  /** Status requests that failed in a row. */
  let failures = 0;
  /** The launcher was clicked for 「转文字」 before the lookup said whether there is anything to do. */
  let wantImport = false;
  /**
   * The page was to be handed over, but the extension turned out not to be connected (no token, or
   * one the server refused). Once it is connected — from the panel's 「去连接」, in another tab — the
   * hand-over goes ahead without another click.
   */
  let importAfterConnect = false;
  let transcriptLoad = idleLoad();
  let notesLoad = idleLoad();
  let notesReadOnce = false;
  /** The notes were asked for in this round of status; ready notes are read once per round. */
  let notesAsked = false;
  /** A revision the server says the transcript has moved on from; the record names the next. */
  let goneRevision: number | null = null;
  /**
   * A video this panel handed over by the audio address its page had loaded. The server answers
   * before it has tried that address; should it turn out no good and the server be able to get the
   * audio by itself (Douyin's public videos), it is asked to — once, without another click.
   */
  let serverFetchFor: string | null = null;
  /** The text so far as the answers so far make it (`soFar` is what of it is shown). */
  let soFarHeld: TextSoFarHeld | null = null;
  /**
   * Bumped whenever the text held stops being the one to go on from (another stretch of
   * transcribing, another video, the panel closed): answers asked for before are dropped.
   */
  let soFarStretch = 0;
  /** The read of the text so far that is out, if any, and what drops it; the next one, if set. */
  let soFarOut: number | null = null;
  let soFarAbort: AbortController | null = null;
  let soFarReads = 0;
  let soFarTimer: unknown;
  let soFarStarted = Number.NEGATIVE_INFINITY;
  let soFarFailures = 0;
  let soFarSeq = 0;

  const refresher = createRefresher(tick, deps.clock);

  function forgetVideo(): void {
    generation++;
    dropped.abort();
    dropped = new AbortController();
    s.video = null;
    s.videoRead = false;
    s.paragraphs = null;
    s.shownRevision = null;
    s.transcriptProblem = null;
    s.notes = null;
    s.notesProblem = null;
    s.busy = null;
    s.importing = null;
    s.actionError = null;
    s.tabChoice = null;
    transcriptLoad = idleLoad();
    notesLoad = idleLoad();
    notesReadOnce = false;
    notesAsked = false;
    goneRevision = null;
    serverFetchFor = null;
    failures = 0;
    wantImport = false;
    dropSoFar();
  }

  /** The server's latest word on the page's video, from a lookup, an import or an action. */
  function adoptVideo(video: VideoSummary): void {
    if (s.video && s.video.id !== video.id) forgetVideo();
    if (s.video) s.video = { ...s.video, ...video };
    else s.video = provisionalDetail(video);
    clearDoneError(video);
  }

  /**
   * An action whose answer never came ("没等到回音") or that was turned down says so until the
   * video shows that what it asked for is happening after all: the page handed over, once the
   * video is there and has not failed; 「重新转录」, once the transcript is under way; the notes,
   * once they are queued or being written. A refusal the state does not answer stays.
   */
  function clearDoneError(video: Pick<VideoSummary, "transcript" | "notes">): void {
    const action = s.actionError?.action;
    if (action === undefined) return;
    const transcript = video.transcript.state;
    const notes = video.notes.state;
    const happening =
      action === "import"
        ? transcript !== "failed"
        : action === "retry"
          ? transcript === "queued" || transcript === "fetching" || transcript === "transcribing"
          : notes === "queued" || notes === "generating";
    if (happening) s.actionError = null;
  }

  function goStale(): void {
    if (s.stale) return;
    s.stale = true;
    refresher.stop();
    stopSoFar();
    dropped.abort();
    deps.changed();
  }

  function fail(problem: Problem | null): void {
    s.problem = problem;
    failures = problem === null ? 0 : failures + 1;
  }

  // ------------------------------------------------------------------ status

  async function tick(): Promise<number | null> {
    if (s.stale || !s.page || !deps.visible()) return null;
    // Nothing on screen to keep current: the launcher is switched off and the panel closed.
    if (!s.open && s.prefsKnown && !s.prefs.launcher) return null;
    let mine = generation;
    const seen = writes;
    try {
      // A read that failed a moment ago is tried again without waiting for the status.
      startReads();
      if (!s.open || s.video === null) {
        const answer = await deps.call({ type: "page_state" }, { signal: dropped.signal });
        if (mine !== generation) return null;
        if (seen !== writes) return 0;
        // The tab's address as the browser has it can lag a moment behind the page's own.
        if (answer.page?.pageUrl !== s.page?.pageUrl) return retryDelay(++failures);
        applyLookup(answer);
        mine = generation;
        if (!s.open || s.video === null) {
          deps.changed();
          return lookupDelay();
        }
        startReads();
        deps.changed();
      }
      const answer = await deps.call(
        { type: "panel_video", videoId: s.video.id },
        { signal: dropped.signal },
      );
      if (mine !== generation) return null;
      if (seen !== writes) return 0;
      if (!answer.ok) {
        if (answer.code === "not_found") {
          // Deleted on the website: look the page up again.
          forgetVideo();
          deps.changed();
          return 0;
        }
        fail(problemOf(answer));
        deps.changed();
        // Only now and then while the token is refused; otherwise soon, then less and less often.
        return answer.code === "unauthorized" ? IDLE_MS : retryDelay(failures);
      }
      fail(null);
      s.video = answer.value;
      s.videoRead = true;
      clearDoneError(answer.value);
      if (s.tab) s.tab = { ...s.tab, video: answer.value };
      startReads();
      notesAsked = false;
      fetchByServer(answer.value);
      deps.changed();
      const delay = nextRefreshDelay(answer.value, true);
      // Speakers are on their way: the text is about to change once more, so keep a close watch.
      const soon = answer.value.transcriptInfo?.speakersPending === true;
      return soon && delay !== null ? Math.min(BUSY_MS, delay) : delay;
    } catch (error) {
      if (error instanceof StaleExtension) {
        goStale();
        return null;
      }
      if (mine !== generation || s.stale) return null;
      // The worker gave no answer at all: it starts again with the next request.
      fail({ message: NO_ANSWER, code: null, transient: "slow" });
      deps.changed();
      return retryDelay(failures);
    }
  }

  function applyLookup(answer: TabState): void {
    s.tab = answer;
    s.newVersion = answer.newVersion;
    if (answer.problem !== null) {
      fail({
        message: answer.problem,
        code: answer.problemCode,
        transient: answer.problemTransient,
      });
      // Asked for 「转文字」 and the answer is "connect first": done once connected, not before.
      if (wantImport && answer.problemCode === "unauthorized") importAfterConnect = true;
      if (answer.problemTransient === null) wantImport = false;
      return;
    }
    fail(null);
    if (answer.video) adoptVideo(answer.video);
    // Gone from the library since it was last seen here.
    else if (s.video) forgetVideo();
    if (answer.importing && s.open && s.busy === null) void joinImport(answer.importing);
    maybeImport();
  }

  /** When to look the page up again. */
  function lookupDelay(): number {
    if (s.problem) return s.problem.code === "unauthorized" ? IDLE_MS : retryDelay(failures);
    if (s.busy === "import" || s.tab?.importing) return BUSY_MS;
    // The launcher's few characters need the busy rhythm at most, never the draft's.
    const delay = nextRefreshDelay(s.open ? null : (s.tab?.video ?? null), true) ?? IDLE_MS;
    return Math.max(BUSY_MS, delay);
  }

  // ------------------------------------------------------------------ transcript and notes

  const ready = (load: Load) => !load.inflight && load.notBefore <= deps.clock.now();

  /**
   * A read failed: again within a few seconds, then less often, whatever the status rhythm is.
   * `rereadVideo` also reads the video's record again right now.
   */
  function failed(load: Load, rereadVideo = false): void {
    load.failures++;
    const wait = retryDelay(load.failures);
    load.notBefore = deps.clock.now() + wait;
    if (rereadVideo) refresher.restart();
    refresher.within(wait);
  }

  /**
   * Starts whatever the open panel is missing: the transcript at the revision the video is known
   * to have, the notes its state says there are. Each is asked for on its own and drawn when it
   * arrives; a lookup's summary is enough to start, so neither waits for the full record.
   */
  function startReads(): void {
    const video = s.video;
    if (!s.open || s.stale || video === null) {
      pollSoFar();
      return;
    }
    s.tabChoice ??= defaultTab(video, s.notes !== null);
    const revision = transcriptRevision(video);
    // After a revision turned out gone, the next one the record names is read without delay.
    const next = goneRevision !== null && revision !== goneRevision;
    if (
      transcriptDue(video, s.shownRevision) &&
      !transcriptLoad.inflight &&
      (next || ready(transcriptLoad))
    ) {
      readTranscript(video.id, revision);
    }
    const state = video.notes.state;
    if (state === "waiting" || state === "unconfigured" || state === "none") {
      s.notes = null;
      s.notesProblem = null;
      notesReadOnce = false;
    } else if (notesDue(video.notes, notesReadOnce) && !notesAsked && ready(notesLoad)) {
      readNotes(video.id);
    }
    // A text so far belongs to one stretch of transcribing: a video that is anything else now
    // (failed, queued again) has none, and the next stretch starts from nothing.
    const live = video.transcript.state === "transcribing" || video.transcript.state === "ready";
    if (!live && (soFarHeld !== null || soFarOut !== null)) dropSoFar();
    pollSoFar();
  }

  function readTranscript(videoId: string, revision: number | null): void {
    const load = transcriptLoad;
    const mine = generation;
    load.inflight = true;
    deps
      .call({ type: "panel_transcript", videoId, revision }, { signal: dropped.signal })
      .then((answer) => {
        if (mine !== generation) return;
        load.inflight = false;
        if (answer.ok) {
          load.failures = 0;
          goneRevision = null;
          showTranscript(answer.value.segments, answer.value.revision ?? revision ?? 0);
        } else if (answer.code === "conflict" && revision !== null) {
          // The transcript has moved on from the revision asked for (speakers arrived, it was
          // transcribed again). Nothing is wrong: the video's record is read again right now,
          // and the revision it names is asked for as soon as it is known.
          goneRevision = revision;
          failed(load, true);
        } else {
          s.transcriptProblem = problemOf(answer);
          failed(load);
        }
        // The video may have moved on to another revision while this one was read.
        startReads();
        deps.changed();
      })
      .catch((error: unknown) => noAnswer(error, mine, load, "transcriptProblem"));
  }

  function showTranscript(segments: readonly Segment[], revision: number): void {
    s.paragraphs = groupParagraphs(segments);
    s.shownRevision = revision;
    s.transcriptProblem = null;
    // The transcript takes the place of the text so far, in this same step.
    dropSoFar();
    // What was read is at least as new as what the record on hand says.
    if (s.video && revision > (transcriptRevision(s.video) ?? 0)) {
      s.video = { ...s.video, transcriptRevision: revision };
    }
  }

  // ------------------------------------------------------------------ the text so far

  /**
   * Whether the text recognised so far is to be read now: the panel is open on its 原文 tab on a
   * page in view, and the video is being transcribed with no transcript to read yet (the first
   * time; while one is transcribed again, the previous transcript stays on screen instead). The
   * video's status goes on being asked for whichever tab is showing.
   */
  function soFarDue(): boolean {
    const video = s.video;
    return (
      s.open &&
      !s.stale &&
      s.tabChoice === "transcript" &&
      deps.visible() &&
      video !== null &&
      video.transcript.state === "transcribing" &&
      transcriptRevision(video) === null
    );
  }

  function stopSoFar(): void {
    if (soFarTimer !== undefined) deps.clock.clearTimeout(soFarTimer);
    soFarTimer = undefined;
  }

  /** Lets go of the text so far: what is out is dropped, and the next read starts from nothing. */
  function dropSoFar(): void {
    soFarStretch++;
    soFarHeld = null;
    s.soFar = null;
    soFarOut = null;
    soFarAbort?.abort();
    soFarAbort = null;
    soFarFailures = 0;
    soFarStarted = Number.NEGATIVE_INFINITY;
    stopSoFar();
  }

  /**
   * Reads the text so far now, or sets the next read, at the website's rhythm (`SO_FAR_MS`, less
   * often after failures); stops whenever it is not wanted (`soFarDue`): the panel closed, the page
   * hidden, the transcription over. Whatever brings it back calls this again.
   */
  function pollSoFar(): void {
    if (!soFarDue()) {
      stopSoFar();
      return;
    }
    if (soFarOut !== null || soFarTimer !== undefined) return;
    const gap = soFarFailures === 0 ? SO_FAR_MS : Math.max(SO_FAR_MS, retryDelay(soFarFailures));
    const wait = soFarStarted + gap - deps.clock.now();
    if (wait <= 0) {
      void readSoFar();
      return;
    }
    soFarTimer = deps.clock.setTimeout(() => {
      soFarTimer = undefined;
      pollSoFar();
    }, wait);
  }

  async function readSoFar(): Promise<void> {
    const video = s.video;
    if (video === null) return;
    const mine = generation;
    const stretch = soFarStretch;
    const read = ++soFarReads;
    soFarOut = read;
    soFarStarted = deps.clock.now();
    // Dropped with the video, and on its own when the text so far is let go.
    const abort = new AbortController();
    soFarAbort = abort;
    const videoGone = dropped.signal;
    const drop = () => abort.abort();
    videoGone.addEventListener("abort", drop, { once: true });
    try {
      const answer = await deps.call(
        { type: "panel_so_far", videoId: video.id, after: soFarHeld?.next ?? 0 },
        { signal: abort.signal },
      );
      if (mine !== generation || stretch !== soFarStretch) return;
      if (answer.ok) {
        soFarFailures = 0;
        holdSoFar(foldTextSoFar(soFarHeld, answer.value));
        deps.changed();
      } else {
        soFarFailures++;
      }
    } catch (error) {
      if (error instanceof StaleExtension) {
        goStale();
        return;
      }
      if (mine !== generation || stretch !== soFarStretch) return;
      soFarFailures++;
    } finally {
      videoGone.removeEventListener("abort", drop);
      if (soFarOut === read) {
        soFarOut = null;
        soFarAbort = null;
      }
    }
    pollSoFar();
  }

  /** Keeps what the answers make of the text, and shows it once there is something to read. */
  function holdSoFar(next: TextSoFarHeld): void {
    const before = soFarHeld;
    soFarHeld = next;
    if (next === before) return;
    if (next.segments.length === 0) {
      s.soFar = null;
      return;
    }
    const about = {
      coveredMs: next.coveredMs,
      durationMs: next.durationMs,
      transcriptRevision: next.transcriptRevision,
    };
    // The same sentences: only what is said about them changed.
    s.soFar =
      s.soFar !== null && before?.segments === next.segments
        ? { ...s.soFar, ...about }
        : { paragraphs: groupParagraphs(next.segments), ...about, seq: ++soFarSeq };
  }

  function readNotes(videoId: string): void {
    const load = notesLoad;
    const mine = generation;
    load.inflight = true;
    notesAsked = true;
    deps
      .call({ type: "panel_notes", videoId }, { signal: dropped.signal })
      .then((answer) => {
        if (mine !== generation) return;
        load.inflight = false;
        if (answer.ok) {
          load.failures = 0;
          notesReadOnce = true;
          s.notesProblem = null;
          // The same revision is the same text: keep the object, so nothing is drawn again.
          const same =
            answer.value?.revision === s.notes?.revision &&
            answer.value?.edited === s.notes?.edited;
          if (!same) s.notes = answer.value;
        } else {
          s.notesProblem = problemOf(answer);
          failed(load);
        }
        deps.changed();
      })
      .catch((error: unknown) => noAnswer(error, mine, load, "notesProblem"));
  }

  function noAnswer(
    error: unknown,
    mine: number,
    load: Load,
    field: "transcriptProblem" | "notesProblem",
  ): void {
    if (error instanceof StaleExtension) {
      goStale();
      return;
    }
    if (mine !== generation) return;
    load.inflight = false;
    s[field] = { message: NO_ANSWER, code: null, transient: "slow" };
    failed(load);
    deps.changed();
  }

  // ------------------------------------------------------------------ actions

  /** Whether a click on 「转文字」 has something to hand over. */
  function importable(): boolean {
    return (
      s.tab?.paired === true &&
      s.problem === null &&
      s.video === null &&
      !s.tab.importing &&
      s.busy === null
    );
  }

  function maybeImport(): void {
    if (!wantImport || s.tab === null || !s.open) return;
    if (s.problem?.transient) return;
    wantImport = false;
    if (!s.tab.paired) importAfterConnect = true;
    else if (importable()) void importPage();
  }

  /** The panel says "connect first": no token, or the server refused the one there is. */
  function notConnected(): boolean {
    return s.tab?.paired === false || s.problem?.code === "unauthorized";
  }

  /** An import or an action ended: what it said replaces whatever was asked for before it. */
  function settle(mine: number): void {
    if (mine !== generation || s.stale) return;
    writes++;
    s.busy = null;
    s.importing = null;
    // Whatever the last lookup said about an import under way, it is over now.
    if (s.tab?.importing) s.tab = { ...s.tab, importing: null };
    startReads();
    deps.changed();
    // Not behind a status request that is still out: its answer is already out of date.
    refresher.restart();
  }

  function imported(result: Imported): void {
    if (!result.ok) {
      if (result.code === "unauthorized") importAfterConnect = true;
      // A video already on screen (found by a lookup meanwhile) is not taken back by a late error.
      if (s.video === null || s.video.transcript.state === "failed") {
        s.actionError = { action: "import", message: result.message };
      }
      return;
    }
    const { video, segments, sent } = result.value;
    adoptVideo(video);
    if (s.tab) s.tab = { ...s.tab, video };
    serverFetchFor = sent === "media" ? video.id : null;
    const revision = video.transcriptRevision ?? null;
    if (segments && revision !== null && s.shownRevision !== revision) {
      showTranscript(segments, revision);
    }
  }

  async function importPage(): Promise<void> {
    if (s.busy !== null || !s.page || s.stale) return;
    const mine = generation;
    // Over a video that failed because the server found the page's audio address no good (expired,
    // typically): the page must come up with another one. After any other failure — the server
    // restarted mid-download, say — the address it has may well still do.
    const why = s.video?.transcript.state === "failed" ? s.video.transcript.error.code : null;
    const fresh = why === "source_unavailable" || why === "source_unsupported";
    s.busy = "import";
    s.actionError = null;
    s.importing = { stage: "reading", startedAt: deps.clock.now() };
    deps.changed();
    // Meanwhile the lookup keeps asking: a video that appears on the server is shown at once.
    refresher.within(BUSY_MS);
    try {
      const result = await deps.call({ type: "page_import", ...(fresh ? { fresh } : {}) });
      if (mine === generation) imported(result);
    } catch (error) {
      if (error instanceof StaleExtension) goStale();
      else if (mine === generation) imported({ ok: false, message: NO_ANSWER });
    } finally {
      settle(mine);
    }
  }

  /**
   * The other half of Douyin's fallback: the address this panel handed over failed on the server
   * (which answers imports before trying the address), and the server says it can get the audio
   * again by itself (`transcribeAgain`) — so it is asked to, which is what 「重新转录」 does. A
   * 小鹅通 lesson has no such second way: its failure waits for 「重新交给 Verbatim」.
   */
  function fetchByServer(video: VideoDetail): void {
    if (serverFetchFor !== video.id) return;
    const transcript = video.transcript;
    if (transcript.state === "queued" || transcript.state === "fetching") return;
    serverFetchFor = null;
    if (transcript.state !== "failed" || !video.transcribeAgain || s.busy !== null) return;
    const code = transcript.error.code;
    if (
      code === "source_unavailable" ||
      code === "source_unsupported" ||
      code === "download_failed"
    ) {
      void runAction("retry");
    }
  }

  /** The page's import was started before this panel knew of it (a reload, another click). */
  async function joinImport(progress: ImportProgress): Promise<void> {
    const mine = generation;
    s.busy = "import";
    s.actionError = null;
    s.importing = progress;
    try {
      const result = await deps.call({ type: "import_join" });
      if (mine === generation && result !== null) imported(result);
    } catch (error) {
      if (error instanceof StaleExtension) goStale();
    } finally {
      settle(mine);
    }
  }

  async function runAction(action: VideoAction): Promise<void> {
    if (s.busy !== null || s.video === null || s.stale) return;
    const mine = generation;
    s.busy = action;
    s.actionError = null;
    deps.changed();
    try {
      const result = await deps.call({ type: "video_action", videoId: s.video.id, action });
      if (mine !== generation) return;
      if (result.ok) {
        adoptVideo(result.value);
        if (s.tab) s.tab = { ...s.tab, video: result.value };
      } else {
        s.actionError = { action, message: result.message };
      }
    } catch (error) {
      if (error instanceof StaleExtension) goStale();
      else if (mine === generation) s.actionError = { action, message: NO_ANSWER };
    } finally {
      settle(mine);
    }
  }

  // ------------------------------------------------------------------ the page and the person

  function setOpen(next: boolean): void {
    if (next === s.open || (s.stale && next)) return;
    s.open = next;
    if (s.stale) {
      deps.changed();
      return;
    }
    if (next) {
      // Each opening chooses its tab afresh, from what is known at that moment.
      s.tabChoice = null;
      startReads();
      deps.changed();
      // A lookup that is out goes on to read the video now that the panel is open: no second round.
      if (!refresher.running()) void refresher.now();
    } else {
      wantImport = false;
      importAfterConnect = false;
      // Read again from the start when it opens again: nothing of it is kept meanwhile.
      dropSoFar();
      deps.changed();
    }
  }

  function leavePage(): void {
    s.tab = null;
    s.problem = null;
    importAfterConnect = false;
    forgetVideo();
  }

  function applyPrefs(next: Prefs): void {
    const enabled = next.launcher && s.prefsKnown && !s.prefs.launcher;
    s.prefs = next;
    s.prefsKnown = true;
    deps.changed();
    if (enabled) void refresher.now();
  }

  return {
    state: s as Readonly<SessionState>,

    /** Reads the stored preferences and looks the page up. */
    start(): void {
      // No answer: the defaults will do, and the launcher is not held back for them.
      readPrefs(deps.call).then(applyPrefs, goStale);
      void refresher.now();
    },

    setOpen,

    /**
     * A click on the launcher: opens the panel and, on a page that is not in Verbatim yet, hands
     * it over in the same click — also when the lookup that says so is still on its way.
     */
    launch(): void {
      if (s.stale) return;
      if (s.tab === null ? s.problem === null : importable()) wantImport = true;
      setOpen(true);
      maybeImport();
    },

    pickTab(choice: PanelTab): void {
      s.tabChoice = choice;
      deps.changed();
      // Back on 原文: what was recognised meanwhile is read at once; on 笔记 it waits.
      pollSoFar();
    },

    importPage: () => void importPage(),
    runAction: (action: VideoAction) => void runAction(action),

    /** 「重试」 on a lookup that failed. */
    retryLookup(): void {
      s.problem = null;
      s.tab = null;
      failures = 0;
      deps.changed();
      void refresher.now();
    },

    /** 「重试」 on a transcript or notes read that failed: now, not at its own next attempt. */
    retryReads(): void {
      transcriptLoad.notBefore = 0;
      notesLoad.notBefore = 0;
      notesAsked = false;
      startReads();
      deps.changed();
    },

    /** The page's address may have changed without a reload: follow it to its next video. */
    navigated(): void {
      if (s.stale) return;
      const next = deps.page();
      if (next?.pageUrl === s.page?.pageUrl) return;
      s.page = next;
      // The old video's reads are dropped here and now, and the new page is looked up at once.
      leavePage();
      deps.changed();
      if (next) refresher.restart();
    },

    /**
     * The account or server changed: whatever was shown belonged to the previous one, so the panel
     * closes and the page is looked up again. Except when the panel was saying "connect first" —
     * that is what the person went to do, in another tab — then it stays open, and a hand-over
     * the person had asked for goes ahead.
     */
    reset(): void {
      if (s.stale) return;
      const carryOn = s.open && notConnected();
      const handOver = carryOn && importAfterConnect;
      s.open = carryOn;
      leavePage();
      wantImport = handOver;
      deps.changed();
      refresher.restart();
    },

    applyPrefs,

    /** The background reports how far this page's import has got. */
    importStage(pageUrl: string, progress: ImportProgress): void {
      if (s.page?.pageUrl !== pageUrl || s.busy !== "import") return;
      s.importing = progress;
      deps.changed();
    },

    /** The page came back into view. */
    wake(): void {
      refresher.soon();
      pollSoFar();
    },

    /** A request found the extension gone from under this page. */
    lost: goStale,

    /** A newer copy of the content script took over the page. */
    destroy(): void {
      s.stale = true;
      refresher.stop();
      stopSoFar();
      dropped.abort();
    },
  };
}

export type Session = ReturnType<typeof createSession>;
