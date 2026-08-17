'use strict';

const VT_XIAOE_SOURCE = 'vt-xiaoe-main-v2';
let vtXiaoeLatest = null;
let vtXiaoeWaiters = [];
let vtXiaoeCapturedFingerprint = '';
let vtXiaoeAutomaticTimer = 0;

function vtXiaoePageId() {
  const match = location.pathname.match(/^\/p\/course\/video\/(v_[0-9A-Za-z_-]{6,80})\/?$/);
  return match ? match[1] : '';
}

function vtResolveXiaoeWaiters(payload) {
  const waiting = vtXiaoeWaiters;
  vtXiaoeWaiters = [];
  waiting.forEach(({ resolve, timer }) => { clearTimeout(timer); resolve(payload); });
}

async function vtHandleAutomaticXiaoeCapture(payload) {
  // The page normally resolves its HLS stream immediately after the detail response. Give it a
  // short window so background-link imports carry video playback as well as the MP3. If playback
  // is unavailable, transcription still starts from audio instead of hanging.
  if (!payload.videoUrl) {
    if (!vtXiaoeAutomaticTimer) {
      vtXiaoeAutomaticTimer = setTimeout(() => {
        vtXiaoeAutomaticTimer = 0;
        if (vtXiaoeLatest) vtHandleAutomaticXiaoeCapture(vtXiaoeLatest);
      }, 3_000);
    }
    return;
  }
  if (vtXiaoeAutomaticTimer) clearTimeout(vtXiaoeAutomaticTimer);
  vtXiaoeAutomaticTimer = 0;
  const fingerprint = `${payload.videoId}:${payload.audioUrl}:${payload.videoUrl || ''}`;
  if (fingerprint === vtXiaoeCapturedFingerprint) return;
  vtXiaoeCapturedFingerprint = fingerprint;
  let result = null;
  try {
    result = await chrome.runtime.sendMessage({ type: 'VT_XIAOE_MEDIA_CAPTURED', payload });
  } catch (_) { return; }
  // Pending link imports are completed by the background worker. It either sends the result
  // back to the workbench or navigates this tab to the task page; this bridge owns no UI.
  return result;
}

function vtWaitForXiaoePlayback(payload) {
  if (payload && payload.videoUrl) return Promise.resolve(payload);
  return new Promise((resolve) => {
    const onPlayback = (event) => {
      if (event.source !== window || event.origin !== location.origin) return;
      const data = event.data;
      if (!data || data.source !== VT_XIAOE_SOURCE || data.type !== 'VT_XIAOE_MEDIA'
        || !data.payload || !data.payload.videoUrl) return;
      window.removeEventListener('message', onPlayback);
      clearTimeout(timer);
      resolve(data.payload);
    };
    const timer = setTimeout(() => {
      window.removeEventListener('message', onPlayback);
      resolve(vtXiaoeLatest || payload);
    }, 3_000);
    window.addEventListener('message', onPlayback);
    window.postMessage({ source: VT_XIAOE_SOURCE, type: 'VT_XIAOE_REQUEST' }, location.origin);
  });
}

window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (!data || data.source !== VT_XIAOE_SOURCE || data.type !== 'VT_XIAOE_MEDIA') return;
  const payload = data.payload || {};
  if (!/^v_[0-9A-Za-z_-]{6,80}$/.test(String(payload.videoId || ''))
    || payload.videoId !== vtXiaoePageId()) return;
  vtXiaoeLatest = payload;
  vtResolveXiaoeWaiters(payload);
  vtHandleAutomaticXiaoeCapture(payload);
});

function vtRequestXiaoeMedia() {
  if (vtXiaoeLatest && vtXiaoeLatest.videoId === vtXiaoePageId()) return Promise.resolve(vtXiaoeLatest);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      vtXiaoeWaiters = vtXiaoeWaiters.filter(entry => entry.resolve !== resolve);
      reject(new Error('没有从小鹅通页面读到独立音频轨，请刷新视频页后重试。'));
    }, 20_000);
    vtXiaoeWaiters.push({ resolve, reject, timer });
    window.postMessage({ source: VT_XIAOE_SOURCE, type: 'VT_XIAOE_REQUEST' }, location.origin);
  });
}

async function vtImportCurrentXiaoe() {
  if (!vtXiaoePageId()) return { ok: false, code: 'NOT_XIAOE_VIDEO', message: '请先打开具体的小鹅通视频页面。' };
  try {
    const payload = await vtWaitForXiaoePlayback(await vtRequestXiaoeMedia());
    const result = await chrome.runtime.sendMessage({ type: 'VT_IMPORT_XIAOE_AUDIO', payload });
    if (!result || !result.ok) throw new Error((result && result.message) || '小鹅通导入失败。');
    return result;
  } catch (error) {
    const message = error && error.message ? error.message : '小鹅通导入失败。';
    return { ok: false, code: 'XIAOE_IMPORT_FAILED', message };
  }
}

function vtRequestOpenXiaoeTask(result) {
  const taskId = String(result && result.taskId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(taskId)) return;
  // sendResponse below is synchronous, but navigation destroys this content-script context.
  // Give Chrome a brief moment to deliver the popup response, then let the background worker
  // navigate the source tab. This still works when the popup has already been dismissed.
  setTimeout(() => {
    chrome.runtime.sendMessage({ type: 'VT_XIAOE_OPEN_TASK', taskId }).catch(() => {});
  }, 100);
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type === 'VT_GET_XIAOE_STATE') {
    sendResponse({
      ok: true,
      isXiaoeVideo: Boolean(vtXiaoePageId()),
      videoId: vtXiaoePageId(),
      mediaReady: Boolean(vtXiaoeLatest),
    });
    return false;
  }
  if (message.type === 'VT_XIAOE_EXTRACT') {
    vtImportCurrentXiaoe().then((result) => {
      sendResponse(result);
      if (result && result.ok) vtRequestOpenXiaoeTask(result);
    });
    return true;
  }
  return false;
});

window.postMessage({ source: VT_XIAOE_SOURCE, type: 'VT_XIAOE_REQUEST' }, location.origin);
globalThis.__VT_XIAOE_CONTENT_READY__ = true;
