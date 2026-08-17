'use strict';

const vtPopupHostPlatforms = new Map([
  ['youtube.com', 'youtube'], ['www.youtube.com', 'youtube'], ['m.youtube.com', 'youtube'], ['youtu.be', 'youtube'],
  ['bilibili.com', 'bilibili'], ['www.bilibili.com', 'bilibili'], ['m.bilibili.com', 'bilibili'],
  ['b23.tv', 'bilibili'], ['www.b23.tv', 'bilibili'],
  ['douyin.com', 'douyin'], ['www.douyin.com', 'douyin'], ['m.douyin.com', 'douyin'], ['v.douyin.com', 'douyin'],
]);
const vtPopupTrailingPunctuation = '.,!?;:，。！？；：、…)]}>》）】〉」』”’';
const vtPopupPlatformMeta = Object.freeze({
  youtube: Object.freeze({ label: 'YouTube', mark: 'YT', startMessage: 'VT_YOUTUBE_START' }),
  bilibili: Object.freeze({ label: 'B 站', mark: 'B', startMessage: 'VT_BILIBILI_START' }),
  douyin: Object.freeze({ label: '抖音', mark: '抖', startMessage: 'VT_DOUYIN_START' }),
  xiaoe: Object.freeze({ label: '小鹅通', mark: '鹅', startMessage: 'VT_XIAOE_START' }),
});

function vtPopupPlatformForHost(value) {
  const host = String(value || '').toLowerCase().replace(/\.$/, '');
  if (/^[^.]+\.h5\.xet\.pomoho\.com$/.test(host)) return 'xiaoe';
  return vtPopupHostPlatforms.get(host) || '';
}

function vtPopupExtractPlatformURL(value) {
  const candidates = String(value || '').match(/https?:\/\/[^\s<>"'`]+/gi) || [];
  for (const raw of candidates) {
    let candidate = raw.trim().replace(/^[<[【]+/, '');
    while (candidate && vtPopupTrailingPunctuation.includes(candidate.at(-1))) candidate = candidate.slice(0, -1);
    try {
      const parsed = new URL(candidate);
      const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) continue;
      if (!vtPopupPlatformForHost(host)) continue;
      if (parsed.port && parsed.port !== (parsed.protocol === 'https:' ? '443' : '80')) continue;
      return parsed.toString();
    } catch (_) { /* Try the next URL-shaped token. */ }
  }
  return '';
}

function vtPopupPlatformForURL(value) {
  try {
    return vtPopupPlatformForHost(new URL(value).hostname);
  } catch (_) {
    return '';
  }
}

function vtPopupCurrentPagePlatform(value) {
  let url;
  try { url = new URL(String(value || '')); } catch (_) { return ''; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return '';
  const platform = vtPopupPlatformForHost(url.hostname);
  if (platform === 'youtube') {
    return url.pathname === '/watch' && Boolean(url.searchParams.get('v')) ? platform : '';
  }
  if (platform === 'bilibili') {
    return /^\/video\/(?:BV[0-9A-Za-z]{10}|av[0-9]+)(?:\/|$)/i.test(url.pathname) ? platform : '';
  }
  if (platform === 'douyin') {
    return /^\/video\/[0-9]{8,32}\/?$/.test(url.pathname) ? platform : '';
  }
  if (platform === 'xiaoe') {
    return /^\/p\/course\/video\/v_[0-9A-Za-z_-]{6,80}\/?$/.test(url.pathname) ? platform : '';
  }
  return '';
}

function vtPopupVideoKey(value) {
  let url;
  try { url = new URL(String(value || '')); } catch (_) { return ''; }
  const platform = vtPopupPlatformForHost(url.hostname);
  if (platform === 'youtube') {
    let videoId = '';
    if (url.hostname === 'youtu.be') videoId = url.pathname.split('/').filter(Boolean)[0] || '';
    else if (url.pathname === '/watch') videoId = url.searchParams.get('v') || '';
    else videoId = (url.pathname.match(/^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{6,20})\/?$/) || [])[1] || '';
    return /^[A-Za-z0-9_-]{6,20}$/.test(videoId) ? `youtube:${videoId}` : '';
  }
  if (platform === 'bilibili') {
    const match = url.pathname.match(/^\/video\/(BV[0-9A-Za-z]{10}|av[0-9]+)(?:\/|$)/i);
    if (!match) return '';
    const page = Math.max(1, Number.parseInt(url.searchParams.get('p') || '1', 10) || 1);
    return `bilibili:${match[1].toLowerCase()}:p${page}`;
  }
  if (platform === 'douyin') {
    const match = url.pathname.match(/^\/video\/([0-9]{8,32})\/?$/);
    return match ? `douyin:${match[1]}` : '';
  }
  if (platform === 'xiaoe') {
    const match = url.pathname.match(/^\/p\/course\/video\/(v_[0-9A-Za-z_-]{6,80})\/?$/);
    return match ? `xiaoe:${url.hostname.toLowerCase()}:${match[1]}` : '';
  }
  return '';
}

function vtPopupMeta(platform) {
  return vtPopupPlatformMeta[platform] || null;
}

globalThis.vtPopupPlatforms = Object.freeze({
  extractPlatformURL: vtPopupExtractPlatformURL,
  platformForURL: vtPopupPlatformForURL,
  currentPagePlatform: vtPopupCurrentPagePlatform,
  videoKey: vtPopupVideoKey,
  meta: vtPopupMeta,
});
