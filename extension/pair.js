/* 工作台桥接:接收「连接扩展」按钮送来的令牌，并把浏览器侧平台链接任务交给后台。
 *
 * 为什么要有它:此前配置扩展要跨 4 个界面(工作台生成令牌 → 复制 → chrome://extensions →
 * 选项页粘贴)。这里让工作台页面直接把令牌交给扩展,用户只需在工作台点一下。
 * 只接受同页面(event.source === window)的已知消息类型。
 */

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const data = event.data;
  if (!data) return;
  if (data.type === 'VT_EXTENSION_PING') {
    // 页面主动问一次。主动上报只在 document_idle 发生一次,页面错过那一下
    // (监听器还没挂上、单页路由切换、弹窗晚开)就再没有第二次机会,
    // 于是明明配好了却一直显示「未连接」。这条让状态可以随时重新校准。
    reportPresence();
    return;
  }
  if (data.type === 'VT_PAIR_EXTENSION' && data.token) {
    chrome.runtime.sendMessage(
      { type: 'VT_PAIR', base: data.base || location.origin, token: data.token },
      (result) => {
        window.postMessage(
          { type: 'VT_PAIR_RESULT', ok: Boolean(result && result.ok) },
          location.origin,
        );
      },
    );
  }
  if (data.type === 'VT_DOUYIN_START' && data.url && data.jobId) {
    chrome.runtime.sendMessage(
      { type: 'VT_DOUYIN_START', url: data.url, jobId: data.jobId },
      (result) => {
        window.postMessage(
          { type: 'VT_DOUYIN_START_RESULT', jobId: data.jobId, result: result || null },
          location.origin,
        );
      },
    );
  }
  if (data.type === 'VT_YOUTUBE_START' && data.url && data.jobId) {
    chrome.runtime.sendMessage(
      { type: 'VT_YOUTUBE_START', url: data.url, jobId: data.jobId },
      (result) => {
        window.postMessage(
          { type: 'VT_YOUTUBE_START_RESULT', jobId: data.jobId, result: result || null },
          location.origin,
        );
      },
    );
  }
  if (data.type === 'VT_XIAOE_START' && data.url && data.jobId) {
    chrome.runtime.sendMessage(
      { type: 'VT_XIAOE_START', url: data.url, jobId: data.jobId },
      (result) => {
        window.postMessage(
          { type: 'VT_XIAOE_START_RESULT', jobId: data.jobId, result: result || null },
          location.origin,
        );
      },
    );
  }
});

chrome.runtime.onMessage.addListener((message) => {
  if (!message) return false;
  if (message.type === 'VT_DOUYIN_RESULT') {
    window.postMessage({
      type: 'VT_DOUYIN_RESULT',
      jobId: message.jobId,
      result: message.result || null,
    }, location.origin);
  }
  if (message.type === 'VT_XIAOE_RESULT') {
    window.postMessage({
      type: 'VT_XIAOE_RESULT',
      jobId: message.jobId,
      result: message.result || null,
    }, location.origin);
  }
  if (message.type === 'VT_DOUYIN_ATTENTION') {
    window.postMessage({ type: 'VT_DOUYIN_ATTENTION', jobId: message.jobId }, location.origin);
  }
  if (message.type === 'VT_YOUTUBE_RESULT') {
    window.postMessage({
      type: 'VT_YOUTUBE_RESULT',
      jobId: message.jobId,
      result: message.result || null,
    }, location.origin);
  }
  if (message.type === 'VT_YOUTUBE_ATTENTION') {
    window.postMessage({
      type: 'VT_YOUTUBE_ATTENTION',
      jobId: message.jobId,
      message: message.message || '',
    }, location.origin);
  }
  return false;
});

// 让工作台页面知道扩展已安装,并如实告诉它「这个站点我配好了没」。
// 只回布尔值,不回令牌——页面主世界拿不到令牌是这套设计的前提。
// 没有这个回报,工作台每次刷新都只能说「未连接」,即使实际早就连上了。
function reportPresence() {
  chrome.runtime.sendMessage({ type: 'VT_PAIR_STATUS', base: location.origin }, (result) => {
    window.postMessage({
      type: 'VT_EXTENSION_PRESENT',
      paired: Boolean(result && result.paired),
    }, location.origin);
  });
}

reportPresence();
