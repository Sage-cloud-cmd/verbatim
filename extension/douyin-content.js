'use strict';

const VT_DOUYIN_SOURCE = 'vt-douyin-main-v1';
let vtDouyinLatest = null;
let vtDouyinWaiters = [];
let vtDouyinCapturedFingerprint = '';
let vtDouyinAttentionSent = false;

function vtDouyinPageId() {
  const match = location.pathname.match(/^\/video\/([0-9]{8,32})\/?$/);
  return match ? match[1] : '';
}

function vtResolveDouyinWaiters(payload) {
  const waiting = vtDouyinWaiters;
  vtDouyinWaiters = [];
  waiting.forEach(({ resolve, timer }) => { clearTimeout(timer); resolve(payload); });
}

async function vtHandleAutomaticDouyinCapture(payload) {
  const fingerprint = `${payload.videoId}:${payload.audioUrl}`;
  if (fingerprint === vtDouyinCapturedFingerprint) return;
  vtDouyinCapturedFingerprint = fingerprint;
  let result = null;
  try {
    result = await chrome.runtime.sendMessage({ type: 'VT_DOUYIN_MEDIA_CAPTURED', payload });
  } catch (_) { return; }
  if (!result || !result.ok) return;
  vtShowSegments([], result.taskId || '');
  displayStatus(result.message || '抖音音频轨已导入，正在转录。', 'success');
}

window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (!data || data.source !== VT_DOUYIN_SOURCE || data.type !== 'VT_DOUYIN_MEDIA') return;
  const payload = data.payload || {};
  if (!/^[0-9]{8,32}$/.test(String(payload.videoId || '')) || payload.videoId !== vtDouyinPageId()) return;
  if (vtDouyinLatest && vtDouyinLatest.videoId !== payload.videoId) vtResetPanel();
  vtDouyinLatest = payload;
  vtResolveDouyinWaiters(payload);
  vtHandleAutomaticDouyinCapture(payload);
});

function vtRequestDouyinMedia() {
  if (vtDouyinLatest && vtDouyinLatest.videoId === vtDouyinPageId()) return Promise.resolve(vtDouyinLatest);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      vtDouyinWaiters = vtDouyinWaiters.filter((entry) => entry.resolve !== resolve);
      reject(new Error('没有从抖音页面读到独立音频轨，请刷新视频页后重试。'));
    }, 20_000);
    vtDouyinWaiters.push({ resolve, reject, timer });
    window.postMessage({ source: VT_DOUYIN_SOURCE, type: 'VT_DOUYIN_REQUEST' }, location.origin);
  });
}

async function vtImportCurrentDouyin() {
  if (!vtDouyinPageId()) return { ok: false, code: 'NOT_DOUYIN_VIDEO', message: '请先打开一个抖音视频页面。' };
  vtShowMessage('正在读取抖音页面自己的独立音频轨…', false);
  try {
    const payload = await vtRequestDouyinMedia();
    const result = await chrome.runtime.sendMessage({ type: 'VT_IMPORT_DOUYIN_AUDIO', payload });
    if (!result || !result.ok) throw new Error((result && result.message) || '抖音导入失败。');
    vtShowSegments([], result.taskId || '');
    displayStatus(result.message || '已送入工作台，正在转录。', 'success');
    return result;
  } catch (error) {
    const message = error && error.message ? error.message : '抖音导入失败。';
    vtShowMessage(message, true);
    displayStatus(message, 'error');
    return { ok: false, code: 'DOUYIN_IMPORT_FAILED', message };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type === 'VT_GET_DOUYIN_STATE') {
    sendResponse({ ok: true, isDouyinVideo: Boolean(vtDouyinPageId()), videoId: vtDouyinPageId() });
    return false;
  }
  if (message.type === 'VT_DOUYIN_EXTRACT') {
    vtImportCurrentDouyin().then(sendResponse);
    return true;
  }
  return false;
});

window.postMessage({ source: VT_DOUYIN_SOURCE, type: 'VT_DOUYIN_REQUEST' }, location.origin);

const vtDouyinChallengeWatch = window.setInterval(() => {
  if (vtDouyinLatest) {
    clearInterval(vtDouyinChallengeWatch);
    return;
  }
  const visibleText = document.body ? String(document.body.innerText || '').slice(0, 800) : '';
  if (!vtDouyinAttentionSent && /验证码|安全验证|完成下列验证|拖动完成/.test(`${document.title}\n${visibleText}`)) {
    vtDouyinAttentionSent = true;
    chrome.runtime.sendMessage({ type: 'VT_DOUYIN_NEEDS_ATTENTION' }).catch(() => {});
    clearInterval(vtDouyinChallengeWatch);
  }
}, 1000);
window.setTimeout(() => clearInterval(vtDouyinChallengeWatch), 20_000);
