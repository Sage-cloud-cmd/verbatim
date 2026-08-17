'use strict';

const vtPopupWait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function vtReadYouTubePageState(tabId) {
  try {
    const state = await chrome.tabs.sendMessage(tabId, { type: 'VT_GET_PAGE_STATE' });
    return state && state.ok && state.isWatchPage ? state : null;
  } catch (_) {
    return null;
  }
}

async function vtProbeYouTubeBridge(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'ISOLATED',
    func: () => ({
      panel: globalThis.__VT_PANEL_READY__ === true,
      content: globalThis.__VT_YOUTUBE_CONTENT_READY__ === true,
    }),
  });
  return results && results[0] && results[0].result || { panel: false, content: false };
}

async function vtWaitForYouTubeBridge(tabId) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const state = await vtReadYouTubePageState(tabId);
    if (state) return state;
    await vtPopupWait(100);
  }
  return null;
}

async function vtEnsureYouTubeBridge(tabId) {
  const existing = await vtReadYouTubePageState(tabId);
  if (existing) return { ok: true, state: existing, repaired: false };

  try {
    const probe = await vtProbeYouTubeBridge(tabId);
    if (!probe.panel) {
      await chrome.scripting.insertCSS({ target: { tabId }, files: ['panel.css'] });
      await chrome.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', files: ['panel.js'] });
    }
    if (!probe.content) {
      await chrome.scripting.executeScript({ target: { tabId }, world: 'ISOLATED', files: ['content.js'] });
    }
    const state = await vtWaitForYouTubeBridge(tabId);
    if (state) return { ok: true, state, repaired: true };
  } catch (_) {
    // The popup can still use the URL-driven background import below.
  }
  return { ok: false, message: '当前页面无法直接连接，将使用后台读取。' };
}

globalThis.vtPopupBridge = Object.freeze({
  ensureYouTube: vtEnsureYouTubeBridge,
  readYouTubeState: vtReadYouTubePageState,
});
