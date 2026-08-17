(() => {
  'use strict';

  // 只为工作台里的抖音官方嵌入页提供 seek。此脚本不读取页面响应、Cookie、
  // 视频/音频地址，也不把任何播放器数据带出官方 iframe。
  const SOURCE = 'video-transcriber-douyin-player-v1';
  const params = new URLSearchParams(location.search);
  const nonce = params.get('vt_nonce') || '';
  const videoId = params.get('vid') || '';

  if (location.hostname !== 'open.douyin.com' || location.pathname !== '/player/video') return;
  if (!/^[a-f0-9]{32}$/.test(nonce) || !/^[0-9]{8,32}$/.test(videoId) || window.parent === window) return;

  function isWorkbenchOrigin(origin) {
    try {
      const url = new URL(origin);
      return url.protocol === 'http:' && url.port === '8765'
        && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
        && !url.username && !url.password;
    } catch (_) { return false; }
  }

  function reply(event, type, extra = {}) {
    event.source.postMessage({ source: SOURCE, type, nonce, videoId, ...extra }, event.origin);
  }

  function playerParts() {
    const player = window.globalDyPlayerInstance;
    const video = document.querySelector('video');
    return { player, video };
  }

  async function waitForPlayer() {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const parts = playerParts();
      if ((parts.player && typeof parts.player.seek === 'function') || parts.video) return parts;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    return playerParts();
  }

  async function seekTo(seconds) {
    const requested = Number(seconds);
    if (!Number.isFinite(requested) || requested < 0 || requested > 14400) throw new Error('invalid-time');
    const { player, video } = await waitForPlayer();
    if ((!player || typeof player.seek !== 'function') && !video) throw new Error('player-unavailable');
    const duration = Number(video && video.duration);
    const target = Number.isFinite(duration) && duration > 0 ? Math.min(requested, duration) : requested;
    if (player && typeof player.seek === 'function') player.seek(target);
    else video.currentTime = target;
    try {
      const result = player && typeof player.play === 'function' ? player.play() : video.play();
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch (_) { /* 浏览器可能要求用户先点一次官方播放器；seek 本身仍已完成。 */ }
  }

  window.addEventListener('message', async (event) => {
    if (event.source !== window.parent || !isWorkbenchOrigin(event.origin)) return;
    const message = event.data;
    if (!message || message.source !== SOURCE || message.nonce !== nonce || message.videoId !== videoId) return;
    if (message.type === 'ping') { reply(event, 'ready'); return; }
    if (message.type !== 'seek' || typeof message.requestId !== 'string' || message.requestId.length > 80) return;
    try {
      await seekTo(message.seconds);
      reply(event, 'seek-result', { requestId: message.requestId, ok: true });
    } catch (_) {
      reply(event, 'seek-result', { requestId: message.requestId, ok: false });
    }
  });
})();
