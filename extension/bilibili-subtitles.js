'use strict';

// Page results are untrusted. Keep only bounded, typed subtitle fields.
function vtBiliResolveCid(pages, p) {
  if (!Array.isArray(pages) || pages.length > 10000
    || !Number.isSafeInteger(p) || p < 1 || p > pages.length) return null;
  const cid = pages[p - 1] && pages[p - 1].cid;
  return Number.isSafeInteger(cid) && cid > 0 ? cid : null;
}

function vtBiliSubtitleUrl(value) {
  if (typeof value !== 'string' || !value || value.length > 12000) return null;
  try {
    const url = new URL(value.startsWith('//') ? `https:${value}` : value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port
      || !['hdslb.com', 'bilibili.com'].some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))) return null;
    return url.href;
  } catch (_) { return null; }
}

function vtBiliChooseTrack(subtitles) {
  if (!Array.isArray(subtitles) || subtitles.length > 100) return null;
  let chosen = null;
  let best = Infinity;
  for (const track of subtitles) {
    if (!track || typeof track !== 'object' || Array.isArray(track)
      || typeof track.lan !== 'string' || !track.lan || track.lan.length > 32
      || !vtBiliSubtitleUrl(track.subtitle_url) || track.ai_type === 1) continue;
    const ai = track.lan.startsWith('ai-');
    if (ai && track.ai_type !== 0) continue;
    if (track.ai_type !== undefined && ![0, 1].includes(track.ai_type)) continue;
    const rank = track.lan.startsWith('zh') ? 0 : ai ? 1 : 2;
    if (rank < best) { chosen = track; best = rank; }
  }
  return chosen;
}

function vtBiliToSegments(body) {
  if (!Array.isArray(body) || body.length > 50000) return [];
  const segments = [];
  let textLength = 0;
  for (const row of body) {
    if (!row || typeof row !== 'object' || Array.isArray(row)
      || typeof row.content !== 'string' || row.content.length > 5000
      || !Number.isFinite(row.from) || !Number.isFinite(row.to)
      || row.from < 0 || row.to < 0 || row.from > 172800 || row.to > 172800) continue;
    const text = row.content.replace(/\\n|\s+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    textLength += text.length;
    if (textLength > 4_000_000) return [];
    segments.push({ start: row.from, end: Math.max(row.from, row.to), text });
    if (segments.length === 20000) break;
  }
  return segments;
}

function vtBiliSubtitleOrigin(track) {
  return track && typeof track.lan === 'string' && track.lan.startsWith('ai-') ? 'ai' : 'manual';
}

function vtBiliVideoIdentity(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const url = new URL(value);
    const match = url.pathname.match(/^\/video\/(BV[0-9A-Za-z]{10})\/?$/);
    const rawPage = url.searchParams.get('p') || '1';
    const p = Number(rawPage);
    if (url.protocol !== 'https:' || url.username || url.password || url.port
      || !['www.bilibili.com', 'm.bilibili.com', 'bilibili.com'].includes(url.hostname)
      || !match || !/^\d+$/.test(rawPage) || !Number.isSafeInteger(p) || p < 1 || p > 10000) return null;
    return { bvid: match[1], p, url: `https://www.bilibili.com/video/${match[1]}${p > 1 ? `?p=${p}` : ''}` };
  } catch (_) { return null; }
}

globalThis.vtBilibiliSubtitles = Object.freeze({
  resolveCid: vtBiliResolveCid,
  chooseTrack: vtBiliChooseTrack,
  toSegments: vtBiliToSegments,
  subtitleOrigin: vtBiliSubtitleOrigin,
  subtitleUrl: vtBiliSubtitleUrl,
  videoIdentity: vtBiliVideoIdentity,
});
