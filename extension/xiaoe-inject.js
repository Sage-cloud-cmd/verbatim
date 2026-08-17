'use strict';

// Runs in 小鹅通's MAIN world before the lesson application starts. It observes only the
// page's own video-detail/play responses, then publishes a bounded metadata envelope. Cookies,
// headers, play_sign, decryption keys and the rest of each response never cross worlds. The
// short-lived HLS URL is optional and is used only for in-browser playback; it never reaches the
// transcription backend or persistent storage.
(() => {
  const SOURCE = 'vt-xiaoe-main-v2';
  let latest = null;
  let pendingVideoUrl = '';

  function pageVideoId() {
    const match = location.pathname.match(/^\/p\/course\/video\/(v_[0-9A-Za-z_-]{6,80})\/?$/);
    return match ? match[1] : '';
  }

  function trustedAudioUrl(value) {
    try {
      const url = new URL(String(value || ''));
      return url.protocol === 'https:' && !url.username && !url.password
        && (!url.port || url.port === '443')
        && url.hostname.toLowerCase() === 'encrypt-k-vod.xet.tech'
        && url.pathname.toLowerCase().endsWith('.mp3');
    } catch (_) {
      return false;
    }
  }

  function trustedVideoUrl(value) {
    const text = String(value || '').trim();
    if (!text || text.length > 12_000) return '';
    try {
      const url = new URL(text);
      if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')
        || url.hostname.toLowerCase() !== 'encrypt-k-vod.xet.tech'
        || !url.pathname.toLowerCase().endsWith('.m3u8')
        || !url.pathname.toLowerCase().includes('/drm/')) return '';
      return url.href;
    } catch (_) {
      return '';
    }
  }

  function findVideoUrl(value) {
    let found = '';
    let visited = 0;
    const walk = (current, depth) => {
      if (found || depth > 8 || visited++ > 500 || current == null) return;
      if (typeof current === 'string') { found = trustedVideoUrl(current); return; }
      if (Array.isArray(current)) { current.slice(0, 100).forEach(item => walk(item, depth + 1)); return; }
      if (typeof current === 'object') Object.values(current).slice(0, 100).forEach(item => walk(item, depth + 1));
    };
    walk(value, 0);
    return found;
  }

  function durationSeconds(value) {
    const amount = Number(value || 0);
    if (!Number.isFinite(amount) || amount <= 0) return 0;
    return amount > 10_000 ? amount / 1000 : amount;
  }

  function publishDetail(payload) {
    const info = payload && payload.data && payload.data.video_info;
    if (!info || typeof info !== 'object') return;
    const videoId = String(info.resource_id || '').trim();
    if (!videoId || videoId !== pageVideoId()) return;
    const audioUrl = String(info.video_audio_url || '').trim();
    const duration = durationSeconds(info.video_length);
    if (!trustedAudioUrl(audioUrl) || !duration || duration > 14_400) return;
    latest = {
      videoId,
      sourceUrl: location.href,
      title: String(info.title || document.title || '小鹅通课程').replace(/\s+/g, ' ').trim().slice(0, 500),
      duration,
      audioUrl,
      ...(pendingVideoUrl ? { videoUrl: pendingVideoUrl } : {}),
    };
    window.postMessage({ source: SOURCE, type: 'VT_XIAOE_MEDIA', payload: latest }, location.origin);
  }

  function publishPlayback(payload) {
    const videoUrl = findVideoUrl(payload);
    if (!videoUrl) return;
    pendingVideoUrl = videoUrl;
    if (!latest) return;
    latest = { ...latest, videoUrl };
    window.postMessage({ source: SOURCE, type: 'VT_XIAOE_MEDIA', payload: latest }, location.origin);
  }

  function isDetailRequest(value) {
    try {
      const url = new URL(typeof value === 'string' ? value : value && value.url, location.href);
      return url.origin === location.origin
        && url.pathname.includes('/xe.course.business_go.video.detail_info.get/');
    } catch (_) {
      return false;
    }
  }

  function isPlaybackRequest(value) {
    try {
      const url = new URL(typeof value === 'string' ? value : value && value.url, location.href);
      return url.origin === location.origin && url.pathname === '/xe.material-center.play/getPlayUrl';
    } catch (_) {
      return false;
    }
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function vtXiaoeFetch(...args) {
      const request = originalFetch.apply(this, args);
      if (isDetailRequest(args[0])) {
        request.then(response => response.clone().json().then(publishDetail).catch(() => {})).catch(() => {});
      } else if (isPlaybackRequest(args[0])) {
        request.then(response => response.clone().json().then(publishPlayback).catch(() => {})).catch(() => {});
      }
      return request;
    };
  }

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function vtXiaoeOpen(method, url, ...rest) {
    this.__vtXiaoeResponse = isDetailRequest(url) ? publishDetail : isPlaybackRequest(url) ? publishPlayback : null;
    return originalOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function vtXiaoeSend(...args) {
    if (this.__vtXiaoeResponse) {
      const publish = this.__vtXiaoeResponse;
      this.addEventListener('load', () => {
        try {
          const payload = this.responseType === 'json' ? this.response : JSON.parse(this.responseText);
          publish(payload);
        } catch (_) { /* Ignore non-JSON or inaccessible responses. */ }
      }, { once: true });
    }
    return originalSend.apply(this, args);
  };

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data;
    if (data && data.source === SOURCE && data.type === 'VT_XIAOE_REQUEST' && latest) {
      window.postMessage({ source: SOURCE, type: 'VT_XIAOE_MEDIA', payload: latest }, location.origin);
    }
  });
})();
