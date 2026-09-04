'use strict';

// Bridges one short-lived 小鹅通 HLS URL from extension storage into the matching local task
// page, and lets that page ask for a fresh one when the signature has expired. The URL is never
// persisted by the workbench and is never sent to its API; refreshing re-opens the course page
// and stores the new signature in the extension only.
(() => {
  const SOURCE = 'vt-xiaoe-workbench-v1';

  // 老详情页 /tasks/<id> 与重构版 /next/tasks/<id> 是同一条任务的两个地址。
  // 只放宽前缀,任务 id 的形状与长度上限不变。
  function taskId() {
    const match = location.pathname.match(/^(?:\/next)?\/tasks\/([A-Za-z0-9_-]{1,64})\/?$/);
    return match ? match[1] : '';
  }

  async function publishPlayback() {
    const id = taskId();
    if (!id) return;
    let result;
    try {
      result = await chrome.runtime.sendMessage({ type: 'VT_XIAOE_GET_PLAYBACK', taskId: id });
    } catch (_) {
      return;
    }
    if (!result || !result.ok || !result.found || result.taskId !== id || !result.videoUrl) return;
    window.postMessage({
      source: SOURCE,
      type: 'VT_XIAOE_PLAYBACK',
      taskId: id,
      videoUrl: result.videoUrl,
      expiresAt: result.expiresAt || null,
    }, location.origin);
  }

  async function requestRefresh(data) {
    const id = taskId();
    if (!id || data.taskId !== id) return;
    let result;
    try {
      result = await chrome.runtime.sendMessage({
        type: 'VT_XIAOE_REFRESH_PLAYBACK',
        taskId: id,
        sourceUrl: String(data.sourceUrl || ''),
        mode: data.mode === 'background' ? 'background' : 'foreground',
      });
    } catch (_) {
      result = { ok: false, code: 'EXTENSION_UNAVAILABLE', message: '扩展没有响应，请在 chrome://extensions 重新加载后重试。' };
    }
    window.postMessage({
      source: SOURCE,
      type: 'VT_XIAOE_REFRESH_STARTED',
      taskId: id,
      result: result || { ok: false, code: 'EXTENSION_UNAVAILABLE' },
    }, location.origin);
  }

  // 续签完成后由 background 主动回传,详情页据此原地挂载新画面。
  chrome.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== 'VT_XIAOE_PLAYBACK_REFRESHED') return false;
    const id = taskId();
    if (!id || message.taskId !== id) return false;
    if (message.result && message.result.ok) {
      publishPlayback();
      return false;
    }
    window.postMessage({
      source: SOURCE,
      type: 'VT_XIAOE_REFRESH_FAILED',
      taskId: id,
      result: message.result || { ok: false },
    }, location.origin);
    return false;
  });

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data;
    if (!data || data.source !== SOURCE) return;
    if (data.type === 'VT_XIAOE_PLAYBACK_REQUEST') publishPlayback();
    else if (data.type === 'VT_XIAOE_REFRESH_REQUEST') requestRefresh(data);
  });

  publishPlayback();
})();
