import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { VideoDetail } from "@verbatim/contract";
import { formatTimestamp, timestampLink } from "@verbatim/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, routeUrl } from "../../api/client";
import { describeError } from "../../api/errors";
import { afterAudioChange } from "../../api/queries";
import { ConfirmDialog } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { toast } from "../../components/toast";
import { formatBytes, platformLabel } from "../../lib/format";
import {
  audioByDefault,
  biliEmbedUrl,
  canSwitchToAudio,
  choosePlayback,
  DOUYIN_EMBED,
  douyinEmbedUrl,
  type Playback,
} from "./sources";
import { loadYouTubeApi, type YouTubePlayer } from "./youtubeApi";

/** `unsupported`: this player cannot jump; the page tells the viewer instead. */
export type SeekResult = "done" | "unsupported";
export type PlayerControl = { kind: Playback["kind"]; seek: (ms: number) => SeekResult };

type SurfaceProps = {
  initialMs: number | undefined;
  onControl: (control: PlayerControl | null) => void;
  onPosition: (ms: number) => void;
  onFail: () => void;
};

function MediaSurface({
  src,
  initialMs,
  play,
  onControl,
  onPosition,
  onFail,
}: SurfaceProps & { src: string; play: boolean }) {
  const ref = useRef<HTMLAudioElement>(null);
  const initial = useRef({ ms: initialMs, play });
  /** In seconds: where the audio was told to be before it knew how long it is. */
  const wanted = useRef<number | null>(null);
  useEffect(() => {
    const audio = ref.current;
    if (!audio) return;
    const go = (ms: number) => {
      wanted.current = ms / 1000;
      audio.currentTime = ms / 1000;
    };
    if (initial.current.ms) go(initial.current.ms);
    if (initial.current.play) void audio.play().catch(() => undefined);
    onControl({
      kind: "media",
      seek: (ms) => {
        go(ms);
        void audio.play().catch(() => undefined);
        return "done";
      },
    });
    return () => onControl(null);
  }, [onControl]);
  return (
    <div className="audio-card">
      <Icon name="headphones" />
      {/* biome-ignore lint/a11y/useMediaCaption: the transcript next to the player is the caption */}
      <audio
        ref={ref}
        controls
        preload="metadata"
        src={src}
        onLoadedMetadata={(e) => {
          // Some browsers drop a position they are given before the audio's length is known.
          const audio = e.currentTarget;
          const at = wanted.current;
          wanted.current = null;
          if (at !== null && Math.abs(audio.currentTime - at) > 1) audio.currentTime = at;
        }}
        onTimeUpdate={(e) => onPosition(e.currentTarget.currentTime * 1000)}
        onError={onFail}
      />
    </div>
  );
}

/**
 * Our own audio that did not load: a dropped connection, a restart during a release, a format
 * this browser cannot play. The audio is still on the server, so the card stays and offers to
 * try again; a timestamp is as good a reason to as the button, and then plays from there.
 */
function MediaRetry({
  onControl,
  onRetry,
}: Pick<SurfaceProps, "onControl"> & { onRetry: (ms?: number) => void }) {
  useEffect(() => {
    onControl({
      kind: "media",
      seek: (ms) => {
        onRetry(ms);
        return "done";
      },
    });
    return () => onControl(null);
  }, [onControl, onRetry]);
  return (
    <div className="audio-card">
      <Icon name="headphones" />
      <span className="audio-note" role="alert">
        音频没加载出来
      </span>
      <button type="button" className="btn btn-card btn-sm" onClick={() => onRetry()}>
        重试
      </button>
    </div>
  );
}

/** How long a jump may stay unanswered before the same timestamp loads it again. */
const BILI_LOAD_MS = 5_000;

function BiliSurface({ id, initialMs, onControl }: SurfaceProps & { id: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  // What the frame element is created with; it changes only when the element has to be swapped.
  const [src, setSrc] = useState(() => biliEmbedUrl(id, (initialMs ?? 0) / 1000, false));
  /** The jump the frame is loading right now. */
  const loading = useRef<{ url: string; since: number } | null>(null);
  useEffect(() => {
    onControl({
      kind: "bilibili",
      seek: (ms) => {
        // No JS API: the embed is loaded again at the new time. The same timestamp clicked again
        // while that is still loading would only start the load over.
        const url = biliEmbedUrl(id, ms / 1000, true);
        const now = performance.now();
        const jump = loading.current;
        if (jump?.url === url && now - jump.since < BILI_LOAD_MS) return "done";
        loading.current = { url, since: now };
        // Not `frame.src = url`: on a frame that has loaded, that adds a history entry, and Back
        // would step through every jump before leaving the page. Replacing the frame's location
        // (allowed across origins) does not; neither does a new frame element's first load,
        // which is the way out if the location cannot be reached.
        try {
          const page = frame.current?.contentWindow;
          if (!page) throw new Error("the frame has no window yet");
          page.location.replace(url);
        } catch {
          setSrc(url);
        }
        return "done";
      },
    });
    return () => onControl(null);
  }, [id, onControl]);
  return (
    <div className="frame-box">
      <iframe
        key={src}
        ref={frame}
        src={src}
        title="B 站播放器"
        allow="autoplay; fullscreen"
        onLoad={() => {
          loading.current = null;
        }}
      />
    </div>
  );
}

function YouTubeSurface({
  id,
  initialMs,
  onControl,
  onPosition,
  onFail,
}: SurfaceProps & { id: string }) {
  const mount = useRef<HTMLDivElement>(null);
  const initial = useRef(initialMs);
  const callbacks = useRef({ onPosition, onFail });
  callbacks.current = { onPosition, onFail };
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const container = mount.current;
    if (!container) return;
    let disposed = false;
    let player: YouTubePlayer | null = null;
    /** The player once it answers; until then a jump waits in `wanted`. */
    let playing: YouTubePlayer | null = null;
    let wanted: number | null = null;
    let timer = 0;
    const go = (to: YouTubePlayer, ms: number) => {
      to.seekTo(ms / 1000, true);
      to.playVideo();
    };
    // The player takes jumps from the start: a timestamp clicked while it loads is where it
    // begins, rather than something the page has to explain away.
    onControl({
      kind: "youtube",
      seek: (ms) => {
        if (playing) go(playing, ms);
        else wanted = ms;
        return "done";
      },
    });
    void loadYouTubeApi().then((api) => {
      if (disposed) return;
      if (!api) {
        callbacks.current.onFail();
        return;
      }
      // YT.Player replaces the element it is given; hand it one React does not own.
      const seat = document.createElement("div");
      container.append(seat);
      player = new api.Player(seat, {
        videoId: id,
        width: "100%",
        height: "100%",
        playerVars: {
          rel: 0,
          playsinline: 1,
          start: Math.floor((initial.current ?? 0) / 1000),
        },
        events: {
          onReady: () => {
            if (disposed || !player) return;
            const current = player;
            playing = current;
            setReady(true);
            if (wanted !== null) go(current, wanted);
            timer = window.setInterval(
              () => callbacks.current.onPosition((Number(current.getCurrentTime()) || 0) * 1000),
              500,
            );
          },
          onError: (event) => {
            // 100/101/150: the video cannot be embedded at all.
            if (!playing || [100, 101, 150].includes(Number(event.data)))
              callbacks.current.onFail();
          },
        },
      });
    });
    return () => {
      disposed = true;
      onControl(null);
      window.clearInterval(timer);
      try {
        player?.destroy();
      } catch {
        // already gone
      }
      container.replaceChildren();
    };
  }, [id, onControl]);

  return (
    <div className="frame-box">
      {ready ? null : (
        <p className="frame-note" role="status">
          <span className="spinner small" aria-hidden="true" />
          正在载入 YouTube 播放器…
        </p>
      )}
      <div ref={mount} />
    </div>
  );
}

function DouyinSurface({ id, onControl }: SurfaceProps & { id: string }) {
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    onControl({ kind: "douyin", seek: () => "unsupported" });
    const node = stage.current;
    if (!node) return () => onControl(null);
    const sync = () => {
      const scale = Math.min(
        node.clientWidth / DOUYIN_EMBED.width,
        node.clientHeight / DOUYIN_EMBED.height,
      );
      node.style.setProperty("--douyin-scale", String(scale || 0));
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => {
      observer.disconnect();
      onControl(null);
    };
  }, [onControl]);
  return (
    <div ref={stage} className="frame-box douyin-stage">
      <iframe
        className="douyin-frame"
        src={douyinEmbedUrl(id)}
        title="抖音播放器"
        width={DOUYIN_EMBED.width}
        height={DOUYIN_EMBED.height}
        referrerPolicy="no-referrer"
        allow="autoplay; fullscreen; picture-in-picture"
      />
    </div>
  );
}

function OriginSurface({
  video,
  url,
  initialMs,
  onControl,
}: SurfaceProps & { video: VideoDetail; url: string }) {
  /** The last time asked for: where the link opens the original, if its links carry a time. */
  const [at, setAt] = useState(initialMs);
  useEffect(() => {
    // A timestamp never leaves the page by itself: the text is highlighted as under any player,
    // and going to the original site stays the person's own press on the link.
    onControl({
      kind: "origin",
      seek: (ms) => {
        setAt(ms);
        return "done";
      },
    });
    return () => onControl(null);
  }, [onControl]);
  const site = platformLabel[video.platform];
  const linkAt = (ms: number) => timestampLink(video.platform, url, ms) ?? url;
  // Told by asking for two times, not by comparing with `url`, which may hold a time already.
  const carriesTime = linkAt(1_000) !== linkAt(2_000);
  return (
    <div className="player-card">
      <Icon name="open_in_new" />
      <p>
        {carriesTime
          ? "这里不能直接播放。点时间戳会高亮对应的文字，下面的链接也跟着换到那个时间。"
          : "这里不能直接播放。点时间戳会高亮对应的文字。"}
      </p>
      <a
        className="btn btn-card"
        href={carriesTime && at !== undefined ? linkAt(at) : url}
        target="_blank"
        rel="noopener noreferrer"
      >
        {carriesTime && at !== undefined
          ? `在 ${site} 打开 ${formatTimestamp(at)} ↗`
          : carriesTime
            ? `在 ${site} 打开原视频 ↗`
            : `在${site}打开原视频 ↗`}
      </a>
    </div>
  );
}

function NoneSurface({ onControl, ready }: SurfaceProps & { ready: boolean }) {
  useEffect(() => {
    onControl({ kind: "none", seek: () => "unsupported" });
    return () => onControl(null);
  }, [onControl]);
  return (
    <div className="player-card">
      <Icon name="headphones" />
      <p>
        {ready
          ? "这个视频的音频已经删除（超过保留期或被手动清理），文字和笔记会一直保留。"
          : "暂时没有可以播放的音频。"}
      </p>
    </div>
  );
}

/** Platforms the server cannot fetch again: without the audio, no 「重新转录」. */
const AUDIO_ONLY_HERE = new Set<VideoDetail["platform"]>(["upload", "xiaoe"]);

/** 「删除音频」 under the player, for a video whose audio the server keeps. */
function DeleteAudio({ video }: { video: VideoDetail }) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const remove = useMutation({
    mutationFn: () => api("deleteVideoMedia", { params: { id: video.id } }),
    onSuccess: (cleared) => {
      setAsking(false);
      toast.success(
        cleared.files > 0 ? `音频已删除，释放 ${formatBytes(cleared.bytes)}` : "音频已经不在了",
      );
      afterAudioChange(queryClient);
    },
    onError: (e) => {
      setAsking(false);
      toast.error(describeError(e));
    },
  });
  const lastCopy = AUDIO_ONLY_HERE.has(video.platform);
  return (
    <>
      <button type="button" className="player-delete" onClick={() => setAsking(true)}>
        删除音频
      </button>
      <ConfirmDialog
        open={asking}
        title="删除这个视频的音频？"
        icon="delete"
        body={
          lastCopy
            ? "删除后不能再用音频播放和精确跳转，这个视频也不能再重新转录（服务器上没有别的音频了）。文字、笔记和封面都会保留。"
            : "删除后不能再用音频播放和精确跳转；需要时仍可以重新转录（服务器会重新下载）。文字、笔记和封面都会保留。"
        }
        confirmLabel="删除音频"
        severe={lastCopy}
        busy={remove.isPending}
        onConfirm={() => remove.mutate()}
        onClose={() => setAsking(false)}
      />
    </>
  );
}

/** Where this browser keeps which of the two players the viewer last chose. */
const CHOICE_KEY = "verbatim:player";

/** True: our audio; false: the platform's player; null: never chosen (or storage is closed). */
function readChoice(): boolean | null {
  try {
    const stored = localStorage.getItem(CHOICE_KEY);
    return stored === "audio" ? true : stored === "embed" ? false : null;
  } catch {
    return null;
  }
}

function writeChoice(audio: boolean): void {
  try {
    localStorage.setItem(CHOICE_KEY, audio ? "audio" : "embed");
  } catch {
    // Storage is closed (private browsing): the choice lasts for this page.
  }
}

/** Where this browser remembers that the offer to jump with the audio was turned down. */
const JUMP_HINT_KEY = "verbatim:bili-jump-hint";

function jumpHintDeclined(): boolean {
  try {
    return localStorage.getItem(JUMP_HINT_KEY) === "declined";
  } catch {
    return false;
  }
}

function declineJumpHint(): void {
  try {
    localStorage.setItem(JUMP_HINT_KEY, "declined");
  } catch {
    // Storage is closed: the offer is gone for this page only.
  }
}

/**
 * Whether this viewer is on our audio wherever a video has any: they chose it, or never chose and
 * the platform's player cannot jump. The page asks before it draws a platform's player from a
 * list's summary, which does not say whether there is audio: that player would be swapped away
 * a moment later.
 */
export function wantsAudio(video: VideoDetail): boolean {
  return readChoice() ?? audioByDefault(video);
}

export function Player({
  video,
  initialMs,
  onControl,
  onPosition,
}: {
  video: VideoDetail;
  initialMs: number | undefined;
  onControl: (control: PlayerControl | null) => void;
  onPosition: (ms: number) => void;
}) {
  const [choice, setChoice] = useState(readChoice);
  const preferAudio = choice ?? audioByDefault(video);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** Where the person is: the last position a player reported or a timestamp asked for. */
  const last = useRef(initialMs);
  /** Where a player that is put up anew begins, and whether it plays at once. */
  const [start, setStart] = useState({ ms: initialMs, play: false });
  /**
   * The B 站 player loads its page again at every jump. Where the audio is there too, the first
   * jump on the page offers it instead, until the person turns the offer down for good.
   */
  const [jumpHint, setJumpHint] = useState(false);
  const switchable = useRef(false);
  switchable.current = canSwitchToAudio(video);
  const report = useCallback(
    (ms: number) => {
      last.current = ms;
      onPosition(ms);
    },
    [onPosition],
  );
  const register = useCallback(
    (control: PlayerControl | null) => {
      const seek = (ms: number) => {
        last.current = ms;
        if (control?.kind === "bilibili" && switchable.current && !jumpHintDeclined())
          setJumpHint(true);
        return control?.seek(ms) ?? "unsupported";
      };
      onControl(control && { ...control, seek });
    },
    [onControl],
  );
  /** To the other player, where this one is; the choice stays from now on. */
  const switchTo = (audio: boolean, play: boolean) => {
    setStart({ ms: last.current, play });
    setChoice(audio);
    writeChoice(audio);
    setJumpHint(false);
  };
  const retry = useCallback((ms?: number) => {
    setStart({ ms: ms ?? last.current, play: ms !== undefined });
    setFailed(null);
    setAttempt((n) => n + 1);
  }, []);

  const chosen = choosePlayback(video, preferAudio);
  const key = `${chosen.kind}:${"id" in chosen ? chosen.id : ""}`;
  // Our own audio that could not load is still there to try again; an embed that could not falls
  // back to the source link.
  const broken = failed === key && chosen.kind === "media";
  const fellBack = failed === key && !broken && chosen.kind !== "origin";
  const playback: Playback = !fellBack
    ? chosen
    : video.sourceUrl
      ? { kind: "origin", url: video.sourceUrl }
      : { kind: "none" };
  const props: SurfaceProps = {
    initialMs: start.ms,
    onControl: register,
    onPosition: report,
    onFail: () => {
      setStart({ ms: last.current, play: false });
      setFailed(key);
    },
  };

  return (
    <section className="player" aria-label="播放器">
      {broken ? (
        <MediaRetry onControl={register} onRetry={retry} />
      ) : playback.kind === "media" ? (
        <MediaSurface
          key={`${key}${attempt}`}
          src={routeUrl("getMedia", { params: { id: video.id } })}
          play={start.play}
          {...props}
        />
      ) : playback.kind === "bilibili" ? (
        <BiliSurface key={key} id={playback.id} {...props} />
      ) : playback.kind === "youtube" ? (
        <YouTubeSurface key={key} id={playback.id} {...props} />
      ) : playback.kind === "douyin" ? (
        <DouyinSurface key={key} id={playback.id} {...props} />
      ) : playback.kind === "origin" ? (
        <OriginSurface key={key} video={video} url={playback.url} {...props} />
      ) : (
        <NoneSurface key={key} ready={video.transcript.state === "ready"} {...props} />
      )}
      {jumpHint && playback.kind === "bilibili" ? (
        <div className="note player-hint" role="status">
          <Icon name="info" />
          <span className="note-text">B 站播放器每跳一次都要重新加载。</span>
          {/* Plays on from the moment just jumped to: the person was about to watch it. */}
          <button
            type="button"
            className="btn btn-tinted btn-sm"
            onClick={() => switchTo(true, true)}
          >
            改用音频，跳转不用重新加载
          </button>
          <button
            type="button"
            className="btn btn-gray btn-sm"
            onClick={() => {
              setJumpHint(false);
              declineJumpHint();
            }}
          >
            不用了
          </button>
        </div>
      ) : null}
      <div className="player-foot">
        {fellBack ? <span>播放器加载失败，已改为原站链接。</span> : null}
        {/* Said once on the page: the offer above says it while it is up. */}
        {playback.kind === "bilibili" && !jumpHint ? (
          <span>B 站播放器跳转时会重新加载。</span>
        ) : null}
        {playback.kind === "douyin" ? <span>抖音播放器不支持跳转，请手动拖动进度条。</span> : null}
        {canSwitchToAudio(video) ? (
          <button
            type="button"
            className="player-switch"
            onClick={() => switchTo(!preferAudio, false)}
          >
            {preferAudio ? "改用原站播放器" : "改用音频播放（可精确跳转）"}
          </button>
        ) : null}
        {video.media.available && video.media.expiresAt ? (
          <span>音频保留到 {new Date(video.media.expiresAt).toLocaleDateString("zh-CN")}</span>
        ) : null}
        {video.media.available ? <DeleteAudio video={video} /> : null}
      </div>
    </section>
  );
}

export function unsupportedSeekMessage(
  kind: PlayerControl["kind"] | undefined,
  ms: number,
): string {
  const at = formatTimestamp(ms);
  if (kind === "douyin") return `抖音播放器不支持跳转，请把进度拖到 ${at}`;
  return `没有可播放的音频，${at} 处的文字已高亮`;
}
