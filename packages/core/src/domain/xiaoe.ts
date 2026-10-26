// 小鹅通 rules the extension and the server share.

/**
 * Where 小鹅通 serves a video lesson's separate audio (`video_info.video_audio_url`): a signed,
 * short-lived plain MP3 the lesson page hands its signed-in viewer, even when the video itself
 * is encrypted. Shops differ in which host they use; both were seen on real lessons (2026-10).
 */
export const XIAOE_AUDIO_HOSTS: readonly string[] = [
  "encrypt-k-vod.xet.tech",
  "v-vod-k.xiaoeknow.com",
];

/** An https address on one of `XIAOE_AUDIO_HOSTS` whose path is an `.mp3` file. */
export function isXiaoeAudioAddress(url: URL): boolean {
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  return (
    url.protocol === "https:" &&
    XIAOE_AUDIO_HOSTS.includes(host) &&
    url.pathname.toLowerCase().endsWith(".mp3")
  );
}

/** A 小鹅通 shop id: `app` and lowercase letters and digits, as in `appezrn4igg1968`. */
export const XIAOE_APP_ID = /^app[a-z0-9]{6,30}$/;

/** A video lesson id, as in `v_698d9570e4b0694c5b88d452`. */
export const XIAOE_VIDEO_ID = /^v_[0-9A-Za-z_-]{6,80}$/;

/**
 * The address Verbatim knows a 小鹅通 video lesson by, whatever domain it was watched on (the
 * shop's 电脑版 `*.pc.xiaoe-tech.com`, its own domain, the 手机版): the shop's 手机版 lesson page.
 * The server derives platform and dedupe key from it, and sends it as the audio's Referer.
 */
export function xiaoeLessonUrl(appId: string, videoId: string): string | null {
  if (!XIAOE_APP_ID.test(appId) || !XIAOE_VIDEO_ID.test(videoId)) return null;
  return `https://${appId}.h5.xet.pomoho.com/p/course/video/${videoId}`;
}

// ---------------------------------------------------------------- 直播回放 (live replays)

/** A live lesson id, as in `l_692d35fee4b0694ca14f0eed`. */
export const XIAOE_ALIVE_ID = /^l_[0-9A-Za-z_-]{6,80}$/;

/**
 * The address Verbatim knows a 小鹅通 live lesson by, like `xiaoeLessonUrl` for video lessons:
 * the shop's 手机版 live page, whatever domain it was watched on. Identity only: the server never
 * requests it.
 */
export function xiaoeLiveUrl(appId: string, aliveId: string): string | null {
  if (!XIAOE_APP_ID.test(appId) || !XIAOE_ALIVE_ID.test(aliveId)) return null;
  return `https://${appId}.h5.xet.pomoho.com/p/course/alive/${aliveId}`;
}

/**
 * Where 小鹅通 serves a finished live lesson's replay. The live page asks
 * `/_alive/api/get_lookback_list` (its signed-in viewer's own request) and gets one signed HLS
 * playlist per line: 字节 (`byte`), 腾讯 (`tx`), 华为 (`hw`). Each is a finished (`ENDLIST`),
 * unencrypted list of MPEG-TS segments carrying video and audio together, the segments relative
 * to the playlist and signed the same way, valid about 12 hours. Seen on a real replay
 * (2026-10-26); no line offered a lower quality or a separate audio track.
 */
export const XIAOE_REPLAY_HOSTS: readonly string[] = [
  "v-tos-k.xiaoeknow.com",
  "ttv-tos.xet.tech",
  "htv-tos.xet.tech",
];

function onReplayHost(url: URL, extension: string): boolean {
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  return (
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    XIAOE_REPLAY_HOSTS.includes(host) &&
    url.pathname.toLowerCase().endsWith(extension)
  );
}

/** A replay playlist: https, no credentials or port, on `XIAOE_REPLAY_HOSTS`, an `.m3u8` path. */
export function isXiaoeReplayPlaylist(url: URL): boolean {
  return onReplayHost(url, ".m3u8");
}

/** One of a replay's segments: the same checks as the playlist, a `.ts` path. */
export function isXiaoeReplaySegment(url: URL): boolean {
  return onReplayHost(url, ".ts");
}
