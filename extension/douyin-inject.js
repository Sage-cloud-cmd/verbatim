'use strict';

// Runs in Douyin's MAIN world at document_start. It observes only the page's own detail response,
// then publishes a deliberately tiny metadata envelope. Full API payloads, cookies and request
// headers never cross into the extension world.
(() => {
  const SOURCE = 'vt-douyin-main-v1';
  let latest = null;

  function trustedAudioUrl(value) {
    try {
      const url = new URL(String(value || ''));
      const host = url.hostname.toLowerCase();
      return url.protocol === 'https:'
        && (host === 'douyinvod.com' || host.endsWith('.douyinvod.com'))
        && url.pathname.toLowerCase().includes('audio');
    } catch (_) {
      return false;
    }
  }

  function durationSeconds(value) {
    const amount = Number(value || 0);
    if (!Number.isFinite(amount) || amount <= 0) return 0;
    return amount > 10_000 ? amount / 1000 : amount;
  }

  function detailFrom(payload) {
    if (!payload || typeof payload !== 'object') return null;
    return payload.aweme_detail
      || (Array.isArray(payload.aweme_list) && payload.aweme_list[0])
      || (payload.data && payload.data.aweme_detail)
      || null;
  }

  function audioUrls(detail) {
    const tracks = detail && detail.video && Array.isArray(detail.video.bit_rate_audio)
      ? detail.video.bit_rate_audio : [];
    const result = [];

    function urlListValues(container) {
      const list = container && container.url_list;
      if (Array.isArray(list)) return list;
      if (!list || typeof list !== 'object') return [];

      // Douyin currently returns url_list as an object instead of the historical string array.
      // Keep a fixed preference order and never walk arbitrary response properties.
      return [list.main_url, list.backup_url, list.fallback_url];
    }

    tracks.forEach((track) => {
      const containers = [track && track.audio_meta, track && track.play_addr, track];
      containers.forEach((container) => {
        const urls = urlListValues(container);
        urls.forEach((url) => { if (trustedAudioUrl(url)) result.push(url); });
      });
    });
    return [...new Set(result)];
  }

  function publish(payload) {
    const detail = detailFrom(payload);
    if (!detail) return;
    const videoId = String(detail.aweme_id || detail.group_id || '').trim();
    if (!/^[0-9]{8,32}$/.test(videoId)) return;
    const pageId = location.pathname.match(/^\/video\/([0-9]{8,32})\/?$/);
    if (pageId && pageId[1] !== videoId) return;
    const audioUrl = audioUrls(detail)[0];
    const duration = durationSeconds(detail.duration || (detail.video && detail.video.duration));
    if (!audioUrl || !duration) return;
    latest = {
      videoId,
      sourceUrl: `https://www.douyin.com/video/${videoId}`,
      title: String(detail.desc || document.title || '抖音视频').replace(/\s+/g, ' ').trim().slice(0, 500),
      duration,
      audioUrl,
    };
    window.postMessage({ source: SOURCE, type: 'VT_DOUYIN_MEDIA', payload: latest }, location.origin);
  }

  function isDetailRequest(value) {
    try {
      const url = new URL(typeof value === 'string' ? value : value && value.url, location.href);
      const host = url.hostname.toLowerCase();
      return (host === 'douyin.com' || host.endsWith('.douyin.com'))
        && url.pathname.includes('/aweme/v1/web/aweme/detail/');
    } catch (_) {
      return false;
    }
  }

  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = function vtDouyinFetch(...args) {
      const request = originalFetch.apply(this, args);
      if (isDetailRequest(args[0])) {
        request.then((response) => response.clone().json().then(publish).catch(() => {})).catch(() => {});
      }
      return request;
    };
  }

  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function vtDouyinOpen(method, url, ...rest) {
    this.__vtDouyinDetail = isDetailRequest(url);
    return originalOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function vtDouyinSend(...args) {
    if (this.__vtDouyinDetail) {
      this.addEventListener('load', () => {
        try {
          const payload = this.responseType === 'json' ? this.response : JSON.parse(this.responseText);
          publish(payload);
        } catch (_) { /* Ignore non-JSON or blocked responses. */ }
      }, { once: true });
    }
    return originalSend.apply(this, args);
  };

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data;
    if (data && data.source === SOURCE && data.type === 'VT_DOUYIN_REQUEST' && latest) {
      window.postMessage({ source: SOURCE, type: 'VT_DOUYIN_MEDIA', payload: latest }, location.origin);
    }
  });
})();
