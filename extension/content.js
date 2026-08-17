'use strict';

const SOURCE = 'video-transcriber-extension';
const MAX_SEGMENTS = 20000;
let activeImport = null;
let importGeneration = 0;

class ExtractError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const sleep = (milliseconds) => new Promise((resolve) => window.setTimeout(resolve, milliseconds));

function videoIdFromPage() {
  const url = new URL(location.href);
  return url.pathname === '/watch' ? url.searchParams.get('v') : '';
}

function canonicalWatchUrl() {
  const id = videoIdFromPage();
  if (!id) throw new ExtractError('NOT_WATCH_PAGE', '请先打开一个 YouTube 视频播放页。');
  return `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
}

function trackList(captions) {
  return (((captions || {}).playerCaptionsTracklistRenderer || {}).captionTracks || [])
    .filter((track) => track && typeof track.baseUrl === 'string');
}

function readJsonObject(text, position) {
  const start = text.indexOf('{', position);
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        try { return JSON.parse(text.slice(start, index + 1)); } catch (_) { return null; }
      }
    }
  }
  return null;
}

function readWatchHtml(html) {
  const captionsMarker = html.indexOf('"captions":');
  const videoMarker = captionsMarker >= 0 ? html.indexOf(',"videoDetails"', captionsMarker) : -1;
  if (captionsMarker >= 0 && videoMarker > captionsMarker) {
    try {
      const captions = JSON.parse(html.slice(captionsMarker + '"captions":'.length, videoMarker));
      const player = readJsonObject(html, html.indexOf('ytInitialPlayerResponse'));
      return { captions, title: (player && player.videoDetails && player.videoDetails.title) || '' };
    } catch (_) { /* Use balanced-object extraction below. */ }
  }
  const player = readJsonObject(html, html.indexOf('ytInitialPlayerResponse'));
  return { captions: player && player.captions, title: (player && player.videoDetails && player.videoDetails.title) || '' };
}

async function readTracksFromWatchHtml() {
  let response;
  try {
    response = await fetch(canonicalWatchUrl(), { credentials: 'include' });
  } catch (_) {
    throw new ExtractError('WATCH_PAGE_UNAVAILABLE', '无法读取当前 YouTube 播放页。');
  }
  if (!response.ok) throw new ExtractError('WATCH_PAGE_UNAVAILABLE', 'YouTube 播放页暂时无法读取。');
  const parsed = readWatchHtml(await response.text());
  return { tracks: trackList(parsed.captions), title: parsed.title };
}

function readTracksFromMainWorld() {
  return new Promise((resolve) => {
    const nonce = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const timer = window.setTimeout(() => finish(null), 1800);
    const script = document.createElement('script');
    script.src = chrome.runtime.getURL('inject.js');
    script.dataset.vtNonce = nonce;
    script.async = false;
    function finish(value) {
      window.clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      script.remove();
      resolve(value);
    }
    function onMessage(event) {
      const data = event.data;
      if (event.source !== window || !data || data.source !== SOURCE || data.type !== 'VT_PLAYER_RESPONSE' || data.nonce !== nonce) return;
      finish(data.player || null);
    }
    window.addEventListener('message', onMessage);
    script.addEventListener('error', () => finish(null), { once: true });
    (document.head || document.documentElement).append(script);
  });
}

function preferredTracks(tracks) {
  const locales = [...new Set([navigator.language, ...(navigator.languages || [])]
    .filter(Boolean).map((locale) => locale.toLowerCase()))];
  const localeMatch = (code) => locales.some((locale) => locale === code || locale.startsWith(`${code}-`) || code.startsWith(`${locale}-`));
  return [...tracks].sort((left, right) => {
    const rank = (track, index) => [
      track.kind === 'asr' ? 1 : 0,
      localeMatch(String(track.languageCode || '').toLowerCase()) ? 0 : 1,
      /^zh(?:-|$)/i.test(String(track.languageCode || '')) ? 0 : 1,
      index,
    ];
    const a = rank(left, tracks.indexOf(left)); const b = rank(right, tracks.indexOf(right));
    for (let index = 0; index < a.length; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
    return 0;
  });
}

function trustedCaptionUrl(baseUrl) {
  let url;
  try { url = new URL(baseUrl); } catch (_) { return null; }
  const trusted = url.protocol === 'https:' && ['www.youtube.com', 'm.youtube.com', 'youtube.com'].includes(url.hostname);
  if (!trusted) return null;
  url.searchParams.set('fmt', 'json3');
  return url.toString();
}

function decodeText(value) {
  const textarea = document.createElement('textarea');
  textarea.innerHTML = value;
  return textarea.value.replace(/\s+/g, ' ').trim();
}

function segmentsFromJson3(payload) {
  const segments = [];
  for (const event of payload.events || []) {
    if (!Array.isArray(event.segs)) continue;
    const text = decodeText(event.segs.map((part) => part.utf8 || '').join(''));
    if (!text) continue;
    const start = Number(event.tStartMs || 0) / 1000;
    const duration = Number(event.dDurationMs || 0) / 1000;
    const segment = { start, text };
    if (duration > 0) segment.end = start + duration;
    segments.push(segment);
  }
  return segments.slice(0, MAX_SEGMENTS);
}

async function fetchCaptionSegments(tracks) {
  let lastError = null;
  for (const track of preferredTracks(tracks)) {
    const url = trustedCaptionUrl(track.baseUrl);
    if (!url) continue;
    try {
      const response = await fetch(url, { credentials: 'include' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const segments = segmentsFromJson3(await response.json());
      // Keep the exact selected caption-track language. The server can then
      // short-circuit a redundant translation without guessing from text.
      if (segments.length) return { segments, language: String(track.languageCode || 'auto') || 'auto' };
    } catch (error) { lastError = error; }
  }
  if (lastError) throw new ExtractError('CAPTION_FETCH_FAILED', '字幕轨存在，但暂时无法读取。');
  return { segments: [], language: 'auto' };
}

function parseTimestamp(value) {
  const units = String(value || '').trim().split(':').map(Number);
  if (!units.length || units.some((unit) => !Number.isFinite(unit))) return null;
  if (units.length === 2) return units[0] * 60 + units[1];
  if (units.length === 3) return units[0] * 3600 + units[1] * 60 + units[2];
  return null;
}

function transcriptRows() {
  const result = new Map();
  document.querySelectorAll('ytd-transcript-segment-renderer').forEach((row) => {
    const timeNode = row.querySelector('.segment-timestamp, button');
    const textNode = row.querySelector('.segment-text, yt-formatted-string');
    const start = parseTimestamp(timeNode && timeNode.textContent);
    const text = decodeText(textNode && textNode.textContent || '');
    if (start !== null && text) result.set(`${start}:${text}`, { start, text });
  });
  return [...result.values()].sort((left, right) => left.start - right.start).slice(0, MAX_SEGMENTS);
}

async function readTracksFromTranscriptPanel() {
  const showTranscript = [...document.querySelectorAll('button, tp-yt-paper-item')].find((node) => /显示文字记录|show transcript/i.test(node.getAttribute('aria-label') || node.textContent || ''));
  if (showTranscript) showTranscript.click();
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const rows = transcriptRows();
    if (rows.length) {
      const container = document.querySelector('ytd-transcript-search-panel-renderer #segments-container, ytd-transcript-renderer #segments-container');
      const allRows = new Map(rows.map((row) => [`${row.start}:${row.text}`, row]));
      for (let scroll = 0; container && scroll < 20; scroll += 1) {
        const previous = container.scrollTop;
        container.scrollTop = container.scrollHeight;
        await sleep(100);
        transcriptRows().forEach((row) => allRows.set(`${row.start}:${row.text}`, row));
        if (container.scrollTop === previous) break;
      }
      return [...allRows.values()].sort((left, right) => left.start - right.start).slice(0, MAX_SEGMENTS);
    }
    await sleep(250);
  }
  return [];
}

function pageTitle() {
  return document.title.replace(/\s*-\s*YouTube$/i, '').trim();
}

function displayStatus(message, type = 'info') {
  let toast = document.getElementById('vt-extension-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'vt-extension-toast';
    toast.style.cssText = 'position:fixed;z-index:2147483647;right:20px;bottom:20px;max-width:330px;padding:12px 14px;border:1px solid rgba(255,255,255,.16);border-radius:10px;background:#151b24;color:#f7f8fa;font:14px/1.45 ui-sans-serif,-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;box-shadow:0 12px 32px rgba(0,0,0,.28)';
    document.documentElement.append(toast);
  }
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
  toast.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
  toast.textContent = message;
  toast.style.background = type === 'error' ? '#b33a3a' : type === 'success' ? '#247658' : '#151b24';
}

function readableError(error) {
  if (error instanceof ExtractError) return { code: error.code, message: error.message };
  return { code: 'EXTRACT_FAILED', message: error && error.message ? error.message : '读取字幕时发生未知错误。' };
}

function invalidateImportSession() {
  // YouTube 是 SPA；同一个 content script 会跨视频继续运行。不能只清 UI，
  // 还要让已经在 fetch / runtime message 中的旧导入失去写回资格。
  importGeneration += 1;
  activeImport = null;
}

function assertCurrentImport(generation, videoId) {
  if (generation !== importGeneration || videoId !== videoIdFromPage()) {
    throw new ExtractError('IMPORT_SUPERSEDED', '当前视频或工作台账号已切换，已取消旧导入。');
  }
}

async function extractAndImport() {
  const id = videoIdFromPage();
  if (!id) throw new ExtractError('NOT_WATCH_PAGE', '请先打开一个 YouTube 视频播放页。');
  const generation = importGeneration;
  const assertCurrent = () => assertCurrentImport(generation, id);
  vtShowMessage('正在读取当前浏览器可见的字幕…', false);
  let title = pageTitle();
  let tracks = [];
  try {
    const htmlResult = await readTracksFromWatchHtml();
    assertCurrent();
    tracks = htmlResult.tracks;
    title = htmlResult.title || title;
  } catch (_) { /* Fall through to the page-context method. */ }
  assertCurrent();
  if (!tracks.length) {
    let player = await readTracksFromMainWorld();
    assertCurrent();
    if (!player) {
      const result = await chrome.runtime.sendMessage({ type: 'VT_READ_MAIN_PLAYER' });
      assertCurrent();
      player = result && result.player;
    }
    tracks = trackList(player && player.captions);
    title = (player && player.videoDetails && player.videoDetails.title) || title;
  }

  let segments = [];
  let language = 'auto';
  if (tracks.length) {
    try {
      const caption = await fetchCaptionSegments(tracks);
      segments = caption.segments;
      language = caption.language;
    } catch (_) { /* Final fallback: visible transcript panel. */ }
    assertCurrent();
  }
  if (!segments.length) {
    segments = await readTracksFromTranscriptPanel();
    assertCurrent();
  }
  if (!segments.length) {
    throw new ExtractError('NO_SUBTITLES', '这个视频没有可读取的字幕，当前版本不会下载视频或音频。');
  }
  // 先把字幕就地显示出来:本地已经拿到了,不必等服务端加工完再让用户看到东西。
  assertCurrent();
  vtShowSegments(segments, '');
  const result = await chrome.runtime.sendMessage({
    type: 'VT_IMPORT_TRANSCRIPT',
    payload: {
      url: `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`,
      title,
      segments,
      text: '',
      language,
    },
  });
  assertCurrent();
  if (!result || !result.ok) throw new ExtractError((result && result.code) || 'IMPORT_FAILED', (result && result.message) || '无法导入到工作台。');
  // 拿到任务 id 后开始在面板里追踪加工进度,用户不必切回工作台。
  vtShowSegments(segments, result.taskId || '');
  displayStatus(result.message, 'success');
  return result;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type === 'VT_GET_PAGE_STATE') {
    sendResponse({ ok: true, isWatchPage: Boolean(videoIdFromPage()), videoId: videoIdFromPage() });
    return false;
  }
  if (message.type === 'VT_EXTRACT') {
    if (!activeImport) {
      let ownedImport;
      ownedImport = extractAndImport().finally(() => {
        // 导航后可能已有新的导入；旧 finally 绝不能释放它的互斥锁。
        if (activeImport === ownedImport) activeImport = null;
      });
      activeImport = ownedImport;
    }
    activeImport.then(sendResponse).catch((error) => {
      const result = { ok: false, ...readableError(error) };
      if (result.code !== 'IMPORT_SUPERSEDED') displayStatus(result.message, 'error');
      sendResponse(result);
    });
    return true;
  }
  return false;
});

window.addEventListener('yt-navigate-finish', () => {
  invalidateImportSession();
  vtResetPanel();
  const toast = document.getElementById('vt-extension-toast');
  if (toast) toast.remove();
});

// 配对或设置保存可能把扩展切到另一账号。当前页面上的任务内容不能继续可见。
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (changes.importToken || changes.workbenchBase) {
    invalidateImportSession();
    vtResetPanel();
  }
});

// Popup repair probes this explicit marker before injecting an older open tab again.
globalThis.__VT_YOUTUBE_CONTENT_READY__ = true;

// Node regression tests provide this object before evaluating the content script. It is absent
// in Chrome, so no testing surface is exposed to pages or extension callers.
if (globalThis.__VT_TEST__) {
  globalThis.__VT_TEST__.content = {
    extractAndImport,
    invalidateImportSession,
    importGeneration: () => importGeneration,
  };
}
