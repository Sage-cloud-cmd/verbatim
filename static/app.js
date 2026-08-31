(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const state = { tasks: [], filter: 'mine', libraryQuery: '', libraryStatus: 'all', view: 'home', pollTimer: null, taskLoadRequest: 0, recorder: null, stream: null, chunks: [], recordStarted: 0, clockTimer: null, rename: null };
  const statusNames = { pending: '等待处理', processing: '正在转录', success: '转录完成', failed: '处理失败' };
  const viewHashes = { home: '#home', files: '#files' };
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const importWorkspace = $('#view-new');
  const heroStage = $('.home-hero-stage');
  if (importWorkspace && heroStage) {
    importWorkspace.classList.remove('app-view');
    importWorkspace.classList.add('home-import-workspace');
    importWorkspace.hidden = false;
    heroStage.append(importWorkspace);
  }

  function viewFromLocation() {
    if (location.hash === '#files') return 'files';
    return 'home';
  }

  function setView(view, updateHistory = true) {
    if (!viewHashes[view]) view = 'home';
    const previousView = state.view;
    const commit = () => {
      state.view = view;
      $$('.app-view').forEach((panel) => { panel.hidden = panel.dataset.view !== view; });
      if (importWorkspace) importWorkspace.hidden = view !== 'home';
      $$('#sidebar .nav-item[data-view-target]').forEach((item) => {
        const active = item.dataset.viewTarget === view;
        item.classList.toggle('active', active);
        if (active) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
      });
      $$('.site-nav [data-view-target]').forEach((item) => {
        const active = item.dataset.viewTarget === view;
        if (active) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
      });
      if (updateHistory && location.hash !== viewHashes[view]) history.pushState({ view }, '', viewHashes[view]);
      document.title = `${view === 'files' ? '所有文件' : '工作台'} · Video Transcriber`;
      window.scrollTo({ top: 0, behavior: 'instant' });
      closeMenu(true);
    };
    // The merged home contains a live upload form; switching it through a View Transition can
    // defer the commit long enough to make a second navigation act on stale state.
    const mergedHomeUsesLiveForm = true;
    const canTransition = !mergedHomeUsesLiveForm && typeof document.startViewTransition === 'function'
      && document.visibilityState === 'visible' && !reduceMotion.matches;
    if (canTransition) document.startViewTransition(commit); else commit();
  }

  document.addEventListener('click', (event) => {
    const control = event.target.closest('[data-view-target]');
    if (!control) return;
    event.preventDefault();
    setView(control.dataset.viewTarget);
  });
  function syncLocationView() {
    const importHash = location.hash === '#new';
    setView(viewFromLocation(), false);
    if (importHash) {
      history.replaceState({ view: 'home' }, '', '#home');
      window.setTimeout(() => focusImport('upload', false), 0);
    }
  }
  window.addEventListener('popstate', syncLocationView);
  window.addEventListener('hashchange', syncLocationView);

  function toast(message, type = 'info', timeout = 4500) {
    const item = document.createElement('div');
    item.className = `toast ${type}`;
    item.setAttribute('role', type === 'error' ? 'alert' : 'status');
    const text = document.createElement('span');
    text.textContent = message;
    const close = document.createElement('button');
    close.type = 'button'; close.setAttribute('aria-label', '关闭通知'); close.textContent = '×';
    close.addEventListener('click', () => item.remove());
    item.append(text, close); $('#toast-region').append(item);
    window.setTimeout(() => item.remove(), timeout);
  }

  async function api(path, options = {}) {
    const response = await fetch(path, options);
    if (response.status === 401) { if (!options.silent401) location.href = `/login?next=${encodeURIComponent(location.pathname)}`; throw new Error('需要登录'); }
    if (response.ok) return response.status === 204 ? null : response.json();
    let message = `请求失败（${response.status}）`;
    try { const body = await response.json(); message = body.detail || message; } catch (_) { /* keep status */ }
    throw new Error(message);
  }

  function activateImportTab(tab) {
    $$('.import-tab').forEach((button) => {
      const active = button === tab;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      const panel = document.getElementById(button.getAttribute('aria-controls'));
      panel.hidden = !active; panel.classList.toggle('active', active);
    });
    const mode = tab.id.replace('tab-', '');
    const context = {
      upload: '最大 4 GiB / 4 小时',
      url: '公开链接与分享文案',
      record: '浏览器麦克风',
      paste: '文字记录',
    }[mode] || '';
    $('#import-card').dataset.importMode = mode;
    $('#import-context').textContent = context;
    $('#choose-file').hidden = mode !== 'upload';
  }

  $$('.import-tab').forEach((tab, index, tabs) => {
    tab.addEventListener('click', () => activateImportTab(tab));
    tab.addEventListener('keydown', (event) => {
      let next = null;
      if (event.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length];
      if (event.key === 'ArrowLeft') next = tabs[(index - 1 + tabs.length) % tabs.length];
      if (event.key === 'Home') next = tabs[0];
      if (event.key === 'End') next = tabs[tabs.length - 1];
      if (next) { event.preventDefault(); activateImportTab(next); next.focus(); }
    });
  });

  function focusImport(mode = 'upload', updateHistory = true) {
    setView('home', updateHistory);
    const targetTab = mode === 'url' ? $('#tab-url') : mode === 'record' ? $('#tab-record') : mode === 'paste' ? $('#tab-paste') : $('#tab-upload');
    activateImportTab(targetTab);
    const focusTarget = mode === 'url' ? $('#url-input') : mode === 'record' ? $('#record-start') : mode === 'paste' ? $('#paste-text') : $('#drop-zone');
    window.setTimeout(() => {
      importWorkspace.scrollIntoView({ behavior: reduceMotion.matches ? 'auto' : 'smooth', block: 'start' });
      focusTarget.focus({ preventScroll: true });
    }, 120);
  }
  $$('[data-focus-import]').forEach((button) => button.addEventListener('click', () => {
    focusImport(button.dataset.importTab || 'upload');
  }));
  $$('[data-unavailable]').forEach((button) => button.addEventListener('click', () => toast(button.dataset.unavailable, 'info')));

  const menu = $('#sidebar');
  const menuToggle = $('#menu-toggle');
  const mobileMenu = matchMedia('(max-width: 820px)');
  function syncMenuAccessibility() {
    const closedOnMobile = mobileMenu.matches && !menu.classList.contains('open');
    menu.inert = closedOnMobile;
    if (closedOnMobile) menu.setAttribute('aria-hidden', 'true'); else menu.removeAttribute('aria-hidden');
  }
  function closeMenu(restoreFocus = false) {
    const wasOpen = menu.classList.contains('open');
    menu.classList.remove('open');
    menuToggle.setAttribute('aria-expanded', 'false');
    menuToggle.setAttribute('aria-label', '打开导航');
    $('#sidebar-scrim').hidden = true;
    syncMenuAccessibility();
    if (restoreFocus && wasOpen) menuToggle.focus();
  }
  $('#menu-toggle').addEventListener('click', () => {
    const opening = !menu.classList.contains('open'); menu.classList.toggle('open', opening);
    menuToggle.setAttribute('aria-expanded', String(opening));
    menuToggle.setAttribute('aria-label', opening ? '关闭导航' : '打开导航');
    $('#sidebar-scrim').hidden = !opening;
    syncMenuAccessibility();
    if (opening) $('.new-video', menu).focus();
  });
  $('#sidebar-scrim').addEventListener('click', () => closeMenu(true));
  $$('#sidebar .nav-item').forEach((el) => el.addEventListener('click', () => {
    closeMenu(!el.hasAttribute('data-space-settings'));
  }));
  mobileMenu.addEventListener('change', () => closeMenu(false));
  syncMenuAccessibility();
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { closeMenu(true); closeSearch(); }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); openSearch(); }
  });

  const platformHosts = new Set([
    'youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be',
    'bilibili.com', 'www.bilibili.com', 'm.bilibili.com', 'b23.tv', 'www.b23.tv',
    'douyin.com', 'www.douyin.com', 'm.douyin.com', 'v.douyin.com',
  ]);
  function platformForHost(value) {
    const host = String(value || '').toLowerCase().replace(/\.$/, '');
    if (/^[^.]+\.h5\.xet\.pomoho\.com$/.test(host)) return 'xiaoe';
    if (host.includes('douyin')) return 'douyin';
    if (host.includes('bilibili') || host === 'b23.tv' || host === 'www.b23.tv') return 'bilibili';
    return platformHosts.has(host) ? 'youtube' : '';
  }
  const trailingURLPunctuation = '.,!?;:，。！？；：、…)]}>》）】〉」』”’';

  function extractPlatformURL(value) {
    const candidates = String(value || '').match(/https?:\/\/[^\s<>"'`]+/gi) || [];
    for (const raw of candidates) {
      let candidate = raw.trim().replace(/^[<[【]+/, '');
      while (candidate && trailingURLPunctuation.includes(candidate.at(-1))) candidate = candidate.slice(0, -1);
      try {
        const parsed = new URL(candidate);
        if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) continue;
        if (!platformForHost(parsed.hostname)) continue;
        if (parsed.port && parsed.port !== (parsed.protocol === 'https:' ? '443' : '80')) continue;
        return parsed.toString();
      } catch (_) { /* Try the next URL-shaped token in the pasted paragraph. */ }
    }
    return '';
  }

  function validateURL(value) {
    if (!value.trim()) return '请输入公开视频链接或整段分享文案';
    if (!extractPlatformURL(value)) return '未找到支持的 YouTube、Bilibili、抖音或小鹅通链接';
    return '';
  }

  function syncDetectedURL() {
    const input = $('#url-input'); const status = $('#url-detected'); if (!input || !status) return;
    const detected = extractPlatformURL(input.value);
    if (!detected) { status.hidden = true; status.textContent = ''; return; }
    const host = new URL(detected).hostname.replace(/^www\./, '');
    const platform = platformForHost(host);
    const label = platform === 'xiaoe' ? '小鹅通' : platform === 'douyin' ? '抖音' : platform === 'bilibili' ? 'Bilibili' : 'YouTube';
    status.textContent = `已识别 ${label} 链接，提交时会自动清理分享文案`;
    status.hidden = false;
  }

  async function createURLTask(url, button) {
    button.disabled = true;
    const oldLabel = button.textContent;
    button.textContent = '正在创建';
    try {
      const task = await api('/api/tasks/url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, language: 'auto' }),
      });
      $('#url-input').value = '';
      if (task.duplicate) toast(task.message || '这个视频已有任务，已直接打开原任务', 'success');
      watchTask(task.id);
      loadTasks(true);
    } catch (error_) {
      $('#url-error').textContent = error_.message;
      $('#url-input').classList.add('invalid');
      toast(error_.message, 'error');
    } finally {
      button.disabled = false;
      button.textContent = oldLabel;
    }
  }

  let platformBridge = null;

  const platformCopy = {
    youtube: {
      label: 'YouTube',
      title: '正在安全读取 YouTube 字幕',
      opening: '正在后台打开 YouTube 链接，等待页面已有字幕…',
      opened: '已打开 YouTube 页面，正在读取并校验已有字幕…',
      timeout: 'YouTube 页面读取超时。请确认链接可以公开播放且视频已有字幕，然后重试。',
      note: '扩展只读取 YouTube 页面已有字幕文本，不下载视频，也不读取或上传 Cookie。',
    },
    douyin: {
      label: '抖音',
      title: '正在安全读取抖音音频轨',
      opening: '正在后台打开抖音链接，等待页面返回独立音频轨…',
      opened: '已打开抖音页面，正在读取并校验独立音频轨…',
      timeout: '抖音页面读取超时。请确认链接可以公开播放，然后重试。',
      note: '扩展只从抖音页面自己的响应中读取独立音频轨，不下载视频，也不读取或上传 Cookie。',
    },
    xiaoe: {
      label: '小鹅通',
      title: '正在安全读取小鹅通音频轨',
      opening: '正在打开视频播放页，等待页面返回独立音频轨…',
      opened: '视频页已打开，正在读取并校验独立音频轨…',
      timeout: '小鹅通页面读取超时。请确认登录状态和课程观看权限后重试。',
      note: '扩展只从小鹅通页面自己的详情响应中读取独立 MP3 地址，不读取或上传 Cookie。',
    },
  };

  function renderPlatformBridgeStatus(platform, message, failed = false) {
    const copy = platformCopy[platform];
    const box = $('#pipeline-watch');
    box.hidden = false;
    box.innerHTML = `<div class="pw-head"><strong id="platform-bridge-title"></strong><span id="platform-bridge-label"></span></div><div class="pw-track"><i id="platform-bridge-fill"></i></div><div id="platform-bridge-stage" class="pw-stage"></div><p id="platform-bridge-note" class="pw-note"></p>`;
    $('#platform-bridge-title').textContent = failed ? `${copy.label} 导入未完成` : copy.title;
    $('#platform-bridge-label').textContent = failed ? '失败' : '浏览器处理中';
    $('#platform-bridge-fill').style.width = failed ? '100%' : '18%';
    $('#platform-bridge-stage').textContent = message;
    $('#platform-bridge-note').textContent = copy.note;
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function finishPlatformBridge(result, error) {
    if (!platformBridge) return;
    clearTimeout(platformBridge.timer);
    const pending = platformBridge;
    platformBridge = null;
    if (error) pending.reject(error); else pending.resolve(result);
  }

  function armPlatformBridgeTimeout(delay) {
    if (!platformBridge) return;
    clearTimeout(platformBridge.timer);
    platformBridge.timer = window.setTimeout(() => {
      if (!platformBridge) return;
      const platform = platformBridge.platform;
      const error = new Error(platformCopy[platform].timeout);
      renderPlatformBridgeStatus(platform, error.message, true);
      finishPlatformBridge(null, error);
    }, delay);
  }

  function createBrowserPlatformTask(platform, url) {
    const copy = platformCopy[platform];
    if (!vtExtensionPresent) {
      throw new Error(`${copy.label} 导入需要 Chrome 扩展。请先加载或重载 extension 目录并刷新本页。`);
    }
    if (platformBridge) throw new Error(`已有一个 ${platformCopy[platformBridge.platform].label} 视频正在读取，请稍候。`);
    const randomPart = crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2);
    const jobId = `${platform}-${Date.now()}-${randomPart}`;
    renderPlatformBridgeStatus(platform, copy.opening);
    return new Promise((resolve, reject) => {
      platformBridge = { platform, jobId, resolve, reject, timer: null };
      armPlatformBridgeTimeout(70_000);
      window.postMessage({ type: `VT_${platform.toUpperCase()}_START`, url, jobId }, location.origin);
    });
  }

  // ---- 粘贴字幕 / 浏览器端导入(0.10.0)----
  // 出口 IP 被 YouTube 拦时的正路:字幕由用户自己的浏览器取得,服务端不出网。
  $('#paste-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const textarea = $('#paste-text'); const error = $('#paste-error');
    const text = textarea.value.trim();
    error.textContent = '';
    if (!text) { error.textContent = '请先粘贴字幕文字记录'; textarea.focus(); return; }
    const button = $('#paste-submit'); button.disabled = true; button.textContent = '正在导入';
    try {
      const created = await api('/api/tasks/transcript-import', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: $('#paste-url').value.trim(), text, language: 'auto' }),
      });
      textarea.value = ''; $('#paste-url').value = '';
      toast(`已导入 ${created.segments} 句，正在加工`, 'success');
      watchTask(created.id); loadTasks(true);
    } catch (requestError) {
      error.textContent = requestError.message;
      toast(requestError.message, 'error');
    } finally {
      button.disabled = false; button.textContent = '导入并加工';
    }
  });

  function bookmarkletSource(token) {
    // 在 YouTube 页面用「当前登录态」读字幕轨,再发回本站。压成一行塞进 javascript: URL。
    return `javascript:(async()=>{try{
var T=${JSON.stringify(token)},A=${JSON.stringify(location.origin + '/api/tasks/transcript-import')};
if(!location.hostname.match(/(^|\\.)youtube\\.com$/)){alert('请在 YouTube 视频页点这个书签');return}
var v=new URLSearchParams(location.search).get('v');if(!v){alert('这不是视频播放页');return}
var p=window.ytInitialPlayerResponse;
if(!p){var h=await(await fetch(location.href,{credentials:'include'})).text();var m=h.match(/ytInitialPlayerResponse\\s*=\\s*(\\{.+?\\});/);if(m)p=JSON.parse(m[1])}
var t=((((p||{}).captions||{}).playerCaptionsTracklistRenderer||{}).captionTracks)||[];
if(!t.length){alert('这个视频没有可读取字幕；当前版本暂不支持无字幕音频转录');return}
var k=t.filter(function(x){return /^zh/.test(x.languageCode)})[0]||t[0];
var j=await(await fetch(k.baseUrl+'&fmt=json3',{credentials:'include'})).json();
var s=(j.events||[]).filter(function(e){return e.segs}).map(function(e){return{start:(e.tStartMs||0)/1000,end:((e.tStartMs||0)+(e.dDurationMs||0))/1000,text:e.segs.map(function(g){return g.utf8||''}).join('').trim()}}).filter(function(x){return x.text});
if(!s.length){alert('字幕解析结果为空');return}
var r=await fetch(A,{method:'POST',headers:{'Content-Type':'application/json','X-Import-Token':T},body:JSON.stringify({url:'https://www.youtube.com/watch?v='+v,title:(((p||{}).videoDetails||{}).title)||document.title.replace(/ - YouTube$/,''),segments:s})});
var d={};try{d=await r.json()}catch(_){}
alert(r.ok?('已导入 '+s.length+' 句，回工作台查看'):('导入失败：'+(d.detail||r.status)))
}catch(e){alert('出错：'+e.message)}})()`.replace(/\n/g, '');
  }

  async function refreshBookmarkletState() {
    try {
      const state_ = await api('/api/import-token', { silent401: true });
      $('#revoke-bookmarklet').hidden = !state_.configured;
      $('#revoke-extension-token').hidden = !state_.configured;
    } catch (_) { /* 未登录或不可用时保持默认 */ }
  }

  function showExtensionToken(token) {
    $('#extension-token-value').textContent = token;
    $('#extension-token-result').hidden = false;
    $('#copy-extension-token').hidden = false;
    $('#revoke-extension-token').hidden = false;
  }

  async function issueImportToken() {
    const result = await api('/api/import-token', { method: 'POST' });
    showExtensionToken(result.token);
    $('#revoke-bookmarklet').hidden = false;
    return result.token;
  }

  // ---- 一键连接扩展(0.11.0)----
  // 扩展装好并重载后,pair.js 会在本页 postMessage 一条 VT_EXTENSION_PRESENT。
  // 按钮始终显示:检测不到扩展时点它要给出可执行的提示,而不是静默隐身(0.11.1 修)。
  let vtExtensionPresent = false;
  let vtPairAnswered = false;
  let vtExtensionPaired = false;

  // 连接状态在三个地方同步:弹窗顶部的状态条、顶栏菜单项、移动侧栏。
  // 用户最需要知道的就是「到底连上没有」,这件事以前完全没有地方说。
  function renderExtensionState() {
    const state = vtExtensionPaired ? 'paired' : vtExtensionPresent ? 'present' : 'absent';
    const copy = {
      paired: ['已连接', '扩展已连接，可以在视频页直接导入。'],
      present: ['未连接', '已检测到扩展，点下面的按钮完成连接。'],
      absent: ['未安装', '还没检测到扩展。按下面第 1 步安装后刷新本页。'],
    }[state];
    const banner = $('#extension-state');
    if (banner) {
      banner.dataset.state = state;
      $('#extension-state-text').textContent = copy[1];
    }
    [$('#header-extension-state'), $('#nav-extension-state')].forEach((node) => {
      if (node) node.textContent = copy[0];
    });
  }

  function openExtensionDialog() {
    const overlay = $('#extension-overlay');
    if (!overlay) return;
    overlay.hidden = false;
    document.body.classList.add('is-dialog-open');
    renderExtensionState();
    const close = overlay.querySelector('[data-extension-close]');
    if (close) close.focus({ preventScroll: true });
  }

  function closeExtensionDialog() {
    const overlay = $('#extension-overlay');
    if (!overlay || overlay.hidden) return;
    overlay.hidden = true;
    document.body.classList.remove('is-dialog-open');
  }

  $$('[data-extension-settings]').forEach((button) => button.addEventListener('click', (event) => {
    event.preventDefault();
    // 顶栏的设置菜单是 <details>,点完要让它收起来,否则弹窗会开在展开的菜单下面。
    const menu = button.closest('details');
    if (menu) menu.open = false;
    openExtensionDialog();
  }));
  $$('[data-extension-close]').forEach((button) => button.addEventListener('click', closeExtensionDialog));
  const extensionOverlay = $('#extension-overlay');
  if (extensionOverlay) {
    extensionOverlay.addEventListener('click', (event) => {
      if (event.target === extensionOverlay) closeExtensionDialog();
    });
  }
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeExtensionDialog();
  });

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data) return;
    if (event.data.type === 'VT_EXTENSION_PRESENT') {
      vtExtensionPresent = true;
      // 扩展如实上报它有没有为本站配好令牌,所以刷新页面后状态依然准确。
      if (event.data.paired) vtExtensionPaired = true;
      const hint = $('#pair-hint');
      if (hint) hint.textContent = event.data.paired
        ? '✓ 扩展已连接，可以直接在视频页导入'
        : '✓ 已检测到扩展，点上面按钮即可连接';
      renderExtensionState();
    }
    if (event.data.type === 'VT_PAIR_RESULT') {
      vtPairAnswered = true;
      vtExtensionPaired = Boolean(event.data.ok);
      toast(event.data.ok ? '扩展已连接：YouTube、B 站、抖音与小鹅通均可导入' : '扩展连接失败，请重试', event.data.ok ? 'success' : 'error');
      const hint = $('#pair-hint');
      if (hint && event.data.ok) hint.textContent = '✓ 已连接，无需再手动粘贴令牌';
      renderExtensionState();
    }
    if (platformBridge && event.data.type === `VT_${platformBridge.platform.toUpperCase()}_START_RESULT`
      && event.data.jobId === platformBridge.jobId) {
      const platform = platformBridge.platform;
      const result = event.data.result;
      if (!result || !result.ok) {
        const error = new Error((result && result.message) || `扩展未能打开 ${platformCopy[platform].label} 页面。`);
        renderPlatformBridgeStatus(platform, error.message, true);
        finishPlatformBridge(null, error);
      } else {
        renderPlatformBridgeStatus(platform, platformCopy[platform].opened);
      }
    }
    if (platformBridge && event.data.type === `VT_${platformBridge.platform.toUpperCase()}_RESULT`
      && event.data.jobId === platformBridge.jobId) {
      const platform = platformBridge.platform;
      const result = event.data.result;
      if (!result || !result.ok) {
        const error = new Error((result && result.message) || `${platformCopy[platform].label} 导入失败。`);
        renderPlatformBridgeStatus(platform, error.message, true);
        finishPlatformBridge(null, error);
        return;
      }
      $('#url-input').value = '';
      syncDetectedURL();
      toast(result.message || `${platformCopy[platform].label} 已导入，正在加工`, 'success');
      watchTask(result.taskId);
      loadTasks(true);
      finishPlatformBridge(result, null);
    }
    if (platformBridge && event.data.type === `VT_${platformBridge.platform.toUpperCase()}_ATTENTION`
      && event.data.jobId === platformBridge.jobId) {
      const platform = platformBridge.platform;
      const message = event.data.message || `${platformCopy[platform].label} 要求完成页面确认，完成后会自动继续导入。`;
      renderPlatformBridgeStatus(platform, message);
      armPlatformBridgeTimeout(310_000);
      toast(`请在 ${platformCopy[platform].label} 标签页完成页面提示，完成后会自动继续`, 'info');
    }
  });

  const pairButton = $('#pair-extension');
  if (pairButton) {
    pairButton.addEventListener('click', async () => {
      pairButton.disabled = true;
      const hint = $('#pair-hint');
      try {
        if (!vtExtensionPresent) {
          if (hint) hint.textContent = '没检测到扩展：请到 chrome://extensions 加载或点 ↻ 重新加载本项目的 extension 目录，然后刷新本页再点一次。';
          toast('没检测到扩展，请先加载/重载扩展再刷新本页', 'error');
          return;
        }
        vtPairAnswered = false;
        const token = await issueImportToken();
        window.postMessage({ type: 'VT_PAIR_EXTENSION', token, base: location.origin }, location.origin);
        setTimeout(() => {
          if (!vtPairAnswered) {
            if (hint) hint.textContent = '扩展没有回应：请到 chrome://extensions 点 ↻ 重新加载扩展后重试。';
            toast('扩展没有回应，请重新加载扩展', 'error');
          }
        }, 2000);
      } catch (error) { toast(error.message, 'error'); }
      finally { pairButton.disabled = false; }
    });
  }

  $('#make-extension-token').addEventListener('click', async () => {
    const button = $('#make-extension-token'); button.disabled = true;
    try {
      await issueImportToken();
      toast('扩展令牌已生成，请复制到扩展设置', 'success');
    } catch (error) { toast(error.message, 'error'); }
    finally { button.disabled = false; }
  });

  $('#copy-extension-token').addEventListener('click', async () => {
    const token = $('#extension-token-value').textContent;
    if (!token) return;
    try {
      await navigator.clipboard.writeText(token);
      toast('令牌已复制，请粘贴到扩展设置', 'success');
    } catch (_) { toast('无法自动复制，请手动选择令牌复制', 'error'); }
  });

  $('#make-bookmarklet').addEventListener('click', async () => {
    const button = $('#make-bookmarklet'); button.disabled = true;
    try {
      const token = await issueImportToken();
      const link = $('#bookmarklet-link');
      link.href = bookmarkletSource(token);
      $('#bookmarklet-result').hidden = false;
      $('#revoke-bookmarklet').hidden = false;
      toast('书签已生成，把它拖到书签栏', 'success');
    } catch (error) { toast(error.message, 'error'); }
    finally { button.disabled = false; }
  });

  $('#revoke-bookmarklet').addEventListener('click', async () => {
    await revokeImportToken();
  });

  $('#revoke-extension-token').addEventListener('click', async () => {
    await revokeImportToken();
  });

  async function revokeImportToken() {
    if (!window.confirm('吊销后，已配置的扩展和已拖到书签栏的旧书签都会立即失效。继续吗？')) return;
    try {
      await api('/api/import-token', { method: 'DELETE' });
      $('#bookmarklet-result').hidden = true; $('#revoke-bookmarklet').hidden = true;
      $('#extension-token-result').hidden = true; $('#copy-extension-token').hidden = true; $('#revoke-extension-token').hidden = true;
      toast('令牌已吊销', 'success');
    } catch (error) { toast(error.message, 'error'); }
  }

  $('#bookmarklet-link').addEventListener('click', (event) => {
    event.preventDefault();
    toast('不要直接点开。请把它拖到浏览器书签栏，再到 YouTube 页面使用。', 'info');
  });

  refreshBookmarkletState();

  $('#url-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('#url-input'); const error = validateURL(input.value);
    $('#url-error').textContent = error; input.classList.toggle('invalid', Boolean(error));
    if (error) { input.focus(); return; }
    const requestedURL = extractPlatformURL(input.value);
    const button = $('#url-submit'); button.disabled = true; button.textContent = '正在创建';
    try {
      const host = new URL(requestedURL).hostname.toLowerCase();
      if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') {
        await createBrowserPlatformTask('youtube', requestedURL);
      } else if (host === 'douyin.com' || host.endsWith('.douyin.com')) {
        await createBrowserPlatformTask('douyin', requestedURL);
      } else if (/^[^.]+\.h5\.xet\.pomoho\.com$/.test(host)) {
        await createBrowserPlatformTask('xiaoe', requestedURL);
      }
      else await createURLTask(requestedURL, button);
    } catch (error_) {
      $('#url-error').textContent = error_.message;
      input.classList.add('invalid');
      toast(error_.message, 'error');
    }
    finally { button.disabled = false; button.textContent = '开始转录'; }
  });
  $('#url-input').addEventListener('input', () => {
    $('#url-error').textContent = '';
    $('#url-input').classList.remove('invalid');
    syncDetectedURL();
  });
  syncDetectedURL();

  const dropZone = $('#drop-zone'); const fileInput = $('#file-input');
  $('#choose-file').addEventListener('click', (event) => { event.stopPropagation(); fileInput.click(); });
  dropZone.addEventListener('click', () => fileInput.click());
  dropZone.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); fileInput.click(); } });
  ['dragenter', 'dragover'].forEach((name) => dropZone.addEventListener(name, (event) => { event.preventDefault(); dropZone.classList.add('dragging'); }));
  ['dragleave', 'drop'].forEach((name) => dropZone.addEventListener(name, (event) => { event.preventDefault(); dropZone.classList.remove('dragging'); }));
  dropZone.addEventListener('drop', (event) => { const file = event.dataTransfer.files[0]; if (file) uploadFile(file); });
  fileInput.addEventListener('change', () => { if (fileInput.files[0]) uploadFile(fileInput.files[0]); fileInput.value = ''; });

  function uploadFile(file) {
    if (file.size > 4 * 1024 * 1024 * 1024) { toast('文件超过 4 GiB 大小限制', 'error'); return; }
    const progress = $('#upload-progress'); progress.hidden = false; $('#upload-name').textContent = file.name;
    const request = new XMLHttpRequest(); request.open('POST', '/api/tasks/upload');
    request.setRequestHeader('X-Filename', file.name); request.setRequestHeader('Content-Type', file.type || 'application/octet-stream'); request.setRequestHeader('X-Language', 'auto');
    request.upload.addEventListener('progress', (event) => {
      if (!event.lengthComputable) return; const amount = Math.round(event.loaded / event.total * 100);
      $('#upload-percent').textContent = `${amount}%`; $('#upload-bar').style.width = `${amount}%`;
    });
    request.addEventListener('load', async () => {
      progress.hidden = true;
      if (request.status >= 200 && request.status < 300) { const task = JSON.parse(request.responseText); watchTask(task.id); loadTasks(true); }
      else { let message = `上传失败（${request.status}）`; try { message = JSON.parse(request.responseText).detail || message; } catch (_) {} toast(message, 'error'); }
    });
    request.addEventListener('error', () => { progress.hidden = true; toast('网络错误，上传未完成', 'error'); });
    request.send(file);
  }

  // ---- 一次性出片(0.8.0):提交后留在首页看整条流水线的真实进度,100% 自动进详情页 ----
  const PIPELINE_STAGES = [
    { lt: 35, label: '解析媒体' },
    { lt: 55, label: '准备转录' },
    { lt: 70, label: '转录' },
    { lt: 85, label: '语义分段' },
    { lt: 100, label: '笔记与章节' },
  ];
  // ---- 转录完成通知 ----
  // 页面在前台时不推送:用户自己看得见,再弹一条系统通知只是噪音。
  // 权限也不主动弹框——进度浮层里给一个按钮,用户点了才申请。
  const NOTIFY_KEY = 'vt-notify-done';

  function notifyAllowedByUser() {
    try { return localStorage.getItem(NOTIFY_KEY) !== 'off'; } catch (_) { return true; }
  }

  function rememberNotifyChoice(on) {
    try { localStorage.setItem(NOTIFY_KEY, on ? 'on' : 'off'); } catch (_) { /* 隐私模式禁存储 */ }
  }

  function notifySupported() {
    return typeof window.Notification === 'function';
  }

  async function requestNotifyPermission() {
    if (!notifySupported()) return false;
    if (Notification.permission === 'denied') return false;
    if (Notification.permission === 'granted') { rememberNotifyChoice(true); return true; }
    const result = await Notification.requestPermission();
    const granted = result === 'granted';
    rememberNotifyChoice(granted);
    return granted;
  }

  function notifyTaskDone(task) {
    if (!notifySupported() || Notification.permission !== 'granted') return;
    if (!notifyAllowedByUser() || !document.hidden) return;
    try {
      const note = new Notification('转录完成', {
        body: task.title || '你的视频已经转录好了',
        icon: '/static/favicon.svg',
        tag: `vt-task-${task.id}`,   // 同一个任务只占一条,轮询重复也不会刷屏
      });
      note.addEventListener('click', () => {
        window.focus();
        location.href = `/tasks/${encodeURIComponent(task.id)}`;
        note.close();
      });
    } catch (_) { /* 系统策略挡掉时静默,不影响页面 */ }
  }

  // 只认「上一轮还没好、这一轮好了」的跃迁。首次加载时没有上一轮,不会补发历史任务。
  function detectCompletions(tasks) {
    const previous = state.taskStatus;
    const current = {};
    tasks.forEach((task) => {
      current[task.id] = task.status;
      if (previous && previous[task.id] && previous[task.id] !== 'success' && task.status === 'success') {
        notifyTaskDone(task);
      }
    });
    state.taskStatus = current;
  }

  function stageLabel(progress) {
    for (const stage of PIPELINE_STAGES) if (progress < stage.lt) return stage.label;
    return '完成';
  }

  // 预计时间只说人话:不到一分钟别报秒数,超过一小时别报分钟。
  // 这里只给数字和单位,"约/预计/还需" 一类修饰交给调用方,免得拼出「预计 约 50 分钟」。
  function etaText(seconds, { short = false } = {}) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    if (total < 60) return short ? '<1 分' : '1 分钟';
    const minutes = Math.round(total / 60);
    if (minutes < 60) return short ? `${minutes} 分` : `${minutes} 分钟`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (short) return rest ? `${hours} 时 ${rest} 分` : `${hours} 小时`;
    return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
  }

  // 状态列只有 132px,主文案必须短;完整解释交给 title。
  function queueHint(task, status) {
    const eta = Number(task.queue_eta_seconds) || 0;
    if (status === 'pending') {
      if (task.queue_duration_known === false) return '排队中，正在解析媒体时长';
      const position = Number(task.queue_position) || 0;
      const parts = [];
      if (position === 1) parts.push('下一个就轮到它');
      else if (position > 1) parts.push(`前面还有 ${position - 1} 个任务`);
      if (eta) parts.push(eta < 60 ? '预计 1 分钟内完成' : `预计 ${etaText(eta)}后完成`);
      return parts.join('，') || '排队中';
    }
    if (status === 'processing') {
      return `${task.stage || '正在处理'}${eta ? `，预计还需 ${etaText(eta)}` : ''}`;
    }
    // 完成和失败不该再显示 stage —— 那是过程信息,留着只会显示成「排队等待处理」。
    return '';
  }
  function watchTask(id) {
    clearTimeout(state.watchTimer);
    state.watchId = id;
    const box = $('#pipeline-watch');
    box.hidden = false;
    box.innerHTML = `<div class="pw-head"><strong id="pw-title">正在解析…</strong><span id="pw-pct">0%</span></div><div class="pw-track"><i id="pw-fill"></i></div><div id="pw-stage" class="pw-stage">排队中…</div><ol id="pw-steps" class="pw-steps">${PIPELINE_STAGES.map((s) => `<li data-lt="${s.lt}">${s.label}</li>`).join('')}</ol><p class="pw-note">完成后自动进入详情页；先干别的也行，任务在后台继续跑。<button type="button" id="pw-notify" class="pw-notify" hidden>完成时通知我</button></p><div id="pw-failed" class="pw-failed" hidden><p id="pw-error"></p><button type="button" id="pw-retry" class="primary-button">重试</button></div>`;
    syncNotifyOffer();
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    pollWatch();
  }

  // 只在「支持通知、还没做过选择」时露出。已授权或已拒绝都不再打扰。
  function syncNotifyOffer() {
    const button = $('#pw-notify');
    if (!button) return;
    button.hidden = !(notifySupported() && Notification.permission === 'default');
    if (button.dataset.bound) return;
    button.dataset.bound = '1';
    button.addEventListener('click', async () => {
      const granted = await requestNotifyPermission();
      button.hidden = true;
      toast(granted ? '好，转录完成时会通知你（页面在后台时才推送）' : '没有开启通知权限，可在浏览器地址栏的站点设置里恢复',
            granted ? 'success' : '');
    });
  }
  async function pollWatch() {
    const id = state.watchId; if (!id) return;
    let task;
    try { task = await api(`/api/tasks/${encodeURIComponent(id)}`); }
    catch (_) { state.watchTimer = window.setTimeout(pollWatch, 3000); return; }
    if (id !== state.watchId) return;
    renderWatch(task);
    if (task.status === 'success') {
      // 这条路径可能赶在列表轮询之前就跳转,所以自己也推一次(不可见才会真的推)。
      notifyTaskDone(task);
      location.href = `/tasks/${encodeURIComponent(id)}`;
      return;
    }
    if (task.status === 'failed') return;
    state.watchTimer = window.setTimeout(pollWatch, 1500);
  }
  function renderWatch(task) {
    const box = $('#pipeline-watch'); if (box.hidden) return;
    const progress = task.status === 'success' ? 100 : Math.max(0, Math.min(100, Number(task.progress) || 0));
    $('#pw-title').textContent = task.title || '解析中…';
    $('#pw-pct').textContent = `${progress}%`;
    $('#pw-fill').style.width = `${progress}%`;
    let stageCopy;
    // 浮层比表格宽裕,这里用完整文案。
    const eta = Number(task.queue_eta_seconds) || 0;
    if (task.status === 'pending') {
      const pos = Number(task.queue_position) || 0;
      const head = pos ? `排队中 · 第 ${pos} 位` : '排队中';
      stageCopy = task.queue_duration_known === false
        ? `${head} · 正在解析时长`
        : `${head}${eta ? ` · 预计 ${etaText(eta)}后完成` : '…'}`;
    }
    else if (task.status === 'failed') stageCopy = '处理失败';
    else if (task.status === 'success') stageCopy = '完成，正在打开详情页…';
    else stageCopy = `${task.stage || stageLabel(progress)}${eta ? ` · 预计还需 ${etaText(eta)}` : '…'}`;    $('#pw-stage').textContent = stageCopy;
    let activeSet = false;
    $$('#pw-steps li').forEach((item) => {
      const done = progress >= Number(item.dataset.lt);
      item.classList.toggle('done', done);
      const active = !done && !activeSet && task.status === 'processing';
      if (active) activeSet = true;
      item.classList.toggle('active', active);
    });
    const failed = task.status === 'failed';
    $('#pw-failed').hidden = !failed;
    if (failed) {
      const imported = Boolean(task.imported_transcript) || task.source_type === 'douyin';
      $('#pw-error').textContent = task.error || (imported ? '字幕已导入，但后续加工失败。请回到原视频页重新导入。' : '处理失败，可重试。');
      $('#pw-retry').hidden = imported;
    }
  }
  document.addEventListener('click', async (event) => {
    if (event.target.id !== 'pw-retry') return;
    event.target.disabled = true;
    try { await api(`/api/tasks/${encodeURIComponent(state.watchId)}/retry`, { method: 'POST' }); $('#pw-failed').hidden = true; pollWatch(); }
    catch (error) { toast(error.message, 'error'); }
    finally { event.target.disabled = false; }
  });

  function mimeForRecording() {
    const choices = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
    return choices.find((type) => window.MediaRecorder && MediaRecorder.isTypeSupported(type)) || '';
  }
  function recordingSupported() { return Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder && mimeForRecording()); }
  if (!recordingSupported()) { $('#record-start').disabled = true; $('#record-status').textContent = '此浏览器不支持兼容的 MediaRecorder 音频录制，请改用文件上传。'; }

  $('#record-start').addEventListener('click', async () => {
    try {
      state.stream = await navigator.mediaDevices.getUserMedia({ audio: true }); state.chunks = [];
      const mimeType = mimeForRecording(); state.recorder = new MediaRecorder(state.stream, { mimeType });
      state.recorder.addEventListener('dataavailable', (event) => { if (event.data.size) state.chunks.push(event.data); });
      state.recorder.addEventListener('stop', () => {
        const blob = new Blob(state.chunks, { type: mimeType });
        const extension = mimeType.includes('mp4') ? 'm4a' : 'webm';
        uploadFile(new File([blob], `recording-${new Date().toISOString().replace(/[:.]/g, '-')}.${extension}`, { type: mimeType.split(';')[0] }));
        state.stream.getTracks().forEach((track) => track.stop()); state.stream = null;
      });
      state.recorder.start(1000); state.recordStarted = Date.now(); $('#record-start').hidden = true; $('#record-stop').hidden = false; $('#record-stop').disabled = false; $('#record-orb').classList.add('recording'); $('#record-title').textContent = '正在录制';
      state.clockTimer = window.setInterval(updateClock, 500); updateClock();
    } catch (error) { toast(error.name === 'NotAllowedError' ? '麦克风权限被拒绝，请在浏览器设置中允许访问' : `无法开始录制：${error.message}`, 'error'); }
  });
  function updateClock() { const seconds = Math.floor((Date.now() - state.recordStarted) / 1000); $('#record-time').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`; }
  $('#record-stop').addEventListener('click', () => {
    if (state.recorder && state.recorder.state !== 'inactive') state.recorder.stop();
    clearInterval(state.clockTimer); $('#record-start').hidden = false; $('#record-stop').hidden = true; $('#record-stop').disabled = true; $('#record-orb').classList.remove('recording'); $('#record-title').textContent = '录制麦克风音频';
  });

  function escapeText(value) { const node = document.createElement('span'); node.textContent = String(value ?? ''); return node.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
  function sourceName(type) { return ({ upload: '本地上传', youtube: 'YouTube', bilibili: 'Bilibili', douyin: '抖音', xiaoe: '小鹅通', recording: '浏览器录制', demo: '演示' })[type] || '媒体'; }
  function sourceMark(type) { return ({ upload: 'UP', youtube: 'YT', bilibili: 'B', douyin: '抖', xiaoe: '鹅', recording: 'REC', demo: 'DEMO' })[type] || 'V'; }
  function formatDate(value) { const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date); }

  function taskCard(task) {
    const status = ['pending', 'processing', 'success', 'failed'].includes(task.status) ? task.status : 'pending';
    const progress = Math.max(0, Math.min(100, Number(task.progress) || 0));
    const attempts = Math.max(0, Number(task.attempts) || 0);
    // 状态列一句话说完:排队说位次,处理说阶段与百分比,其余就是状态名。
    let stateCopy = statusNames[status];
    if (status === 'pending') {
      const position = Math.max(0, Number(task.queue_position) || 0);
      const eta = Number(task.queue_eta_seconds) || 0;
      const head = task.queue_stage === 'requeued'
        ? `重排${position ? ` · 第 ${position} 位` : ''}`
        : (position ? `第 ${position} 位` : '排队中');
      // 时长没解析出来时不报数字——编一个分钟数比不说更糟。
      const tail = task.queue_duration_known === false ? '解析中' : (eta ? etaText(eta, { short: true }) : '');
      stateCopy = tail ? `${head} · ${tail}` : head;
    } else if (status === 'processing') {
      const eta = Number(task.queue_eta_seconds) || 0;
      stateCopy = `${progress}%${eta ? ` · 剩 ${etaText(eta, { short: true })}` : ''}`
        + `${attempts > 1 ? ` · 第 ${attempts} 次` : ''}`;
    }
    const hint = queueHint(task, status);
    const stageTitle = hint ? ` title="${escapeText(hint)}"` : '';
    const retry = status === 'failed' && !['demo', 'douyin'].includes(task.source_type) && !task.imported_transcript
      ? `<button class="row-act" type="button" data-action="retry" aria-label="重试" title="重试"><svg class="icon" aria-hidden="true"><use href="#icon-refresh"/></svg></button>` : '';
    // 失败原因不另起一行 —— 行高一旦不齐,整张表的纵向节奏就断了,改成标题后的一枚提示。
    const why = task.error
      ? `<i class="task-why" role="img" aria-label="失败原因" title="${escapeText(task.error)}">!</i>` : '';
    const renaming = state.rename && state.rename.id === task.id;
    const title = status === 'success'
      ? `<a class="task-title" href="/tasks/${encodeURIComponent(task.id)}" title="${escapeText(task.title)}">${escapeText(task.title)}</a>`
      : `<span class="task-title" title="${escapeText(task.title)}">${escapeText(task.title)}</span>`;
    const name = renaming
      ? `<form class="task-rename-form" data-rename-form novalidate>`
        + `<input class="task-title-input" name="title" type="text" maxlength="180" value="${escapeText(state.rename.draft)}" aria-label="新的任务名称" autocomplete="off" ${state.rename.busy ? 'disabled' : ''}>`
        + `<button class="rename-confirm" type="submit" aria-label="保存名称" title="保存"><svg class="icon" aria-hidden="true"><use href="#icon-check"/></svg></button>`
        + `<button class="rename-cancel" type="button" data-action="rename-cancel" aria-label="取消重命名" title="取消"><svg class="icon" aria-hidden="true"><use href="#icon-close"/></svg></button>`
        + `<span class="rename-error sr-only" role="alert">${escapeText(state.rename.error || '')}</span></form>`
      : `${title}${why}<button class="rename-trigger" type="button" data-action="rename" aria-label="重命名：${escapeText(task.title)}" title="重命名"><svg class="icon" aria-hidden="true"><use href="#icon-edit"/></svg></button>`;
    return `<div class="task-row is-${status}${renaming ? ' is-renaming' : ''}" data-task-id="${escapeText(task.id)}">`
      + `<span class="task-mark" aria-hidden="true">${sourceMark(task.source_type)}</span>`
      + `<div class="task-name">${name}</div>`
      + `<span class="task-source">${sourceName(task.source_type)}</span>`
      + `<time class="task-when">${formatDate(task.created_at)}</time>`
      + `<span class="task-state ${status}"${stageTitle}><i aria-hidden="true"></i>${escapeText(stateCopy)}</span>`
      + `<span class="task-tools">${retry}`
      + `<button class="row-act danger" type="button" data-action="delete" aria-label="删除" title="删除"><svg class="icon" aria-hidden="true"><use href="#icon-close"/></svg></button></span>`
      + `${status === 'processing' ? `<i class="task-bar" style="width:${progress}%" aria-hidden="true"></i>` : ''}`
      + `</div>`;
  }

  function renderHome() {
    const personal = state.tasks.filter((task) => task.source_type !== 'demo');
    $('#nav-file-count').textContent = String(personal.length);
  }

  function filteredLibraryTasks() {
    let tasks = state.tasks;
    if (state.filter === 'examples') tasks = tasks.filter((task) => task.source_type === 'demo');
    if (state.filter === 'mine') tasks = tasks.filter((task) => task.source_type !== 'demo');
    if (state.libraryStatus !== 'all') tasks = tasks.filter((task) => task.status === state.libraryStatus);
    const query = state.libraryQuery.trim().toLowerCase();
    if (query) tasks = tasks.filter((task) => String(task.title || '').toLowerCase().includes(query));
    return tasks;
  }

  function renderTasks() {
    const tasks = filteredLibraryTasks();
    $('#task-grid').innerHTML = tasks.map(taskCard).join(''); $('#task-grid').setAttribute('aria-busy', 'false');
    $('#empty-state').hidden = tasks.length > 0; $('#task-grid').hidden = tasks.length === 0;
    // 没有任务时表头也要收起来,否则空状态上方会孤零零挂一排列名。
    const table = $('#task-table'); if (table) table.hidden = tasks.length === 0;
    $('#task-status').textContent = `已显示 ${tasks.length} 个任务`;
    $('#library-summary-text').textContent = `显示 ${tasks.length} 个文件，共 ${state.tasks.length} 个任务`;
    renderHome();
  }

  function beginTaskRename(card) {
    const task = state.tasks.find((item) => item.id === card.dataset.taskId);
    if (!task) return;
    state.rename = {
      id: task.id,
      draft: task.title || '',
      titleRevision: Math.max(0, Number(task.title_revision) || 0),
      busy: false,
      error: '',
    };
    renderTasks();
    const input = $(`[data-task-id="${CSS.escape(task.id)}"] .task-title-input`);
    if (input) { input.focus(); input.select(); }
  }

  function cancelTaskRename() {
    if (!state.rename || state.rename.busy) return;
    const id = state.rename.id;
    state.rename = null;
    renderTasks();
    const trigger = $(`[data-task-id="${CSS.escape(id)}"] [data-action="rename"]`);
    if (trigger) trigger.focus();
  }

  async function saveTaskRename(form) {
    if (!state.rename || state.rename.busy) return;
    const input = $('.task-title-input', form);
    const title = input.value.replace(/\s+/g, ' ').trim();
    if (!title) { input.setAttribute('aria-invalid', 'true'); toast('名称不能为空', 'error'); input.focus(); return; }
    if (title.length > 180) { input.setAttribute('aria-invalid', 'true'); toast('名称不能超过 180 个字符', 'error'); input.focus(); return; }
    state.rename.draft = title; state.rename.busy = true; state.rename.error = '';
    input.disabled = true; $$('button', form).forEach((button) => { button.disabled = true; });
    try {
      const result = await api(`/api/tasks/${encodeURIComponent(state.rename.id)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, expected_title_revision: state.rename.titleRevision }),
      });
      const task = state.tasks.find((item) => item.id === result.id);
      if (task) Object.assign(task, { title: result.title, title_revision: result.title_revision, title_user_edited: true, updated_at: result.updated_at });
      state.rename = null; state._sig = null; renderTasks(); toast('名称已保存', 'success', 2200);
      loadTasks(true);
    } catch (error) {
      state.rename.busy = false; state.rename.error = error.message; state.rename.draft = input.value;
      input.disabled = false; input.setAttribute('aria-invalid', 'true');
      $$('button', form).forEach((button) => { button.disabled = false; });
      const errorNode = $('.rename-error', form); if (errorNode) errorNode.textContent = error.message;
      toast(error.message, 'error'); input.focus(); input.select();
    }
  }

  function showMine() {
    state.filter = 'mine';
    $$('.file-tab').forEach((item) => { const active = item.dataset.filter === 'mine'; item.classList.toggle('active', active); item.setAttribute('aria-selected', String(active)); });
    $('.all-files').classList.remove('active');
  }
  async function loadTasks(silent = false) {
    const request = ++state.taskLoadRequest;
    clearTimeout(state.pollTimer); state.pollTimer = null;
    try {
      const tasks = await api('/api/tasks?view=list', silent ? { silent401: true } : {});
      // Initial load, manual refresh, upload completion and polling may overlap.  Only the most
      // recently requested snapshot may replace the library or decide whether polling continues.
      if (request !== state.taskLoadRequest) return false;
      state.tasks = tasks;
      detectCompletions(tasks);
      // ETA 每秒都在变,签名只取到分钟,否则整张表每次轮询都要重画一遍。
      const sig = JSON.stringify(state.tasks.map((t) => [t.id, t.status, t.progress, t.stage, t.queue_position, t.queue_stage, Math.round((Number(t.queue_eta_seconds) || 0) / 60), t.error, t.title, t.source_type, t.imported_transcript]));
      if (sig !== state._sig) { state._sig = sig; if (!state.rename) renderTasks(); }
      const active = state.tasks.some((task) => task.status === 'pending' || task.status === 'processing');
      // 背景跟着真实任务状态走:有任务在跑就活跃起来,刚跑完放一次涟漪,空了就静下来。
      // 这样不盯进度条也能余光感知"它在干活",是静态官网做不到的事。
      if (window.vtGrid) {
        if (active) window.vtGrid.setActivity('working');
        else window.vtGrid.setActivity(state._bgActive ? 'done' : 'idle');
      }
      if (window.dsFluidBg && window.dsFluidBg.tune && state._bgActive !== active) {
        window.dsFluidBg.tune(active ? { speed: 62, swirlBoost: 1.05 } : { speed: 28, swirlBoost: 0.8 });
      }
      state._bgActive = active;
      if (active) state.pollTimer = window.setTimeout(() => loadTasks(true), 2000);
      return true;
    } catch (error) {
      if (request !== state.taskLoadRequest) return false;
      $('#task-grid').setAttribute('aria-busy', 'false');
      if (error.message === '需要登录') { clearTimeout(state.pollTimer); toast('登录已过期，请刷新页面后重新登录', 'error'); }
      else if (!silent) toast(`无法加载文件：${error.message}`, 'error');
      return false;
    }
  }
  window.addEventListener('vt:tasks-changed', () => loadTasks(true));

  $('#task-grid').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-action]'); if (!button) return;
    const card = button.closest('[data-task-id]'); const id = card.dataset.taskId;
    if (button.dataset.action === 'rename') { beginTaskRename(card); return; }
    if (button.dataset.action === 'rename-cancel') { cancelTaskRename(); return; }
    if (button.dataset.action === 'delete' && !window.confirm('确定删除这个任务吗？上传的媒体也会一并移除。')) return;
    button.disabled = true;
    try {
      if (button.dataset.action === 'retry') { await api(`/api/tasks/${encodeURIComponent(id)}/retry`, { method: 'POST' }); toast('任务已重新进入处理队列', 'success'); }
      if (button.dataset.action === 'delete') { await api(`/api/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' }); toast('任务已删除', 'success'); }
      await loadTasks();
    } catch (error) { toast(error.message, 'error'); button.disabled = false; }
  });
  $('#task-grid').addEventListener('input', (event) => {
    if (state.rename && event.target.matches('.task-title-input')) state.rename.draft = event.target.value;
  });
  $('#task-grid').addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && event.target.matches('.task-title-input')) { event.preventDefault(); cancelTaskRename(); }
  });
  $('#task-grid').addEventListener('submit', (event) => {
    const form = event.target.closest('[data-rename-form]'); if (!form) return;
    event.preventDefault(); saveTaskRename(form);
  });
  $$('.file-tab').forEach((tab, index, tabs) => tab.addEventListener('click', () => {
    tabs.forEach((item) => { const active = item === tab; item.classList.toggle('active', active); item.setAttribute('aria-selected', String(active)); item.tabIndex = active ? 0 : -1; });
    $('.all-files').classList.remove('active');
    state.filter = tab.dataset.filter; renderTasks();
  }));
  $('.all-files').addEventListener('click', () => { state.filter = 'all'; $$('.file-tab').forEach((item) => { item.classList.remove('active'); item.setAttribute('aria-selected', 'false'); }); $('.all-files').classList.add('active'); renderTasks(); });
  $('#library-search').addEventListener('input', (event) => { state.libraryQuery = event.target.value; renderTasks(); });
  $('#library-status').addEventListener('change', (event) => { state.libraryStatus = event.target.value; renderTasks(); });
  $('#refresh-tasks').addEventListener('click', async () => { await loadTasks(); toast('文件列表已刷新', 'success', 2200); });
  $('#logout-button').addEventListener('click', async () => {
    state.taskLoadRequest += 1; clearTimeout(state.pollTimer);
    await fetch('/api/logout', { method: 'POST' });
    location.href = '/login';
  });
  $$('[data-logout]').forEach((button) => button.addEventListener('click', () => $('#logout-button').click()));
  const siteSettings = $('.site-settings');
  if (siteSettings) {
    siteSettings.addEventListener('click', (event) => {
      if (event.target.closest('.site-settings-menu')) siteSettings.open = false;
    });
    document.addEventListener('pointerdown', (event) => {
      if (siteSettings.open && !siteSettings.contains(event.target)) siteSettings.open = false;
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && siteSettings.open) {
        event.preventDefault();
        siteSettings.open = false;
        siteSettings.querySelector('summary').focus();
      }
    }, true);
  }

  // --- 转录库全文搜索:侧栏「搜索」或 Cmd/Ctrl+K 打开,结果点标题进详情、点命中深链到时间点 ---
  function el(tag, text, cls) { const node = document.createElement(tag); if (text != null) node.textContent = text; if (cls) node.className = cls; return node; }
  function formatClock(value) { const total = Math.max(0, Math.floor(Number(value) || 0)); const m = String(Math.floor(total % 3600 / 60)).padStart(2, '0'); const s = String(total % 60).padStart(2, '0'); const h = Math.floor(total / 3600); return h ? `${h}:${m}:${s}` : `${m}:${s}`; }
  function highlightMatch(text, query) {
    const nodes = []; const lower = text.toLowerCase(); const needle = query.toLowerCase(); let i = 0;
    if (!needle) return [document.createTextNode(text)];
    while (true) { const at = lower.indexOf(needle, i); if (at < 0) { nodes.push(document.createTextNode(text.slice(i))); break; } if (at > i) nodes.push(document.createTextNode(text.slice(i, at))); nodes.push(el('mark', text.slice(at, at + query.length))); i = at + query.length; }
    return nodes;
  }
  const searchOverlay = $('#search-overlay'), searchInput = $('#search-input'), searchResults = $('#search-results');
  let searchTimer = null, searchSeq = 0;
  let searchLastFocus = null;
  function openSearch() {
    if (!searchOverlay) return;
    if (searchOverlay.hidden) searchLastFocus = document.activeElement;
    searchOverlay.hidden = false;
    searchInput.focus(); searchInput.select(); closeMenu();
  }
  function closeSearch(restoreFocus = true) {
    if (!searchOverlay || searchOverlay.hidden) return;
    searchOverlay.hidden = true;
    if (restoreFocus && searchLastFocus && typeof searchLastFocus.focus === 'function') searchLastFocus.focus();
  }
  function renderSearch(data) {
    searchResults.replaceChildren();
    if (!data.results.length) { searchResults.append(el('p', data.query.length < 2 ? '输入至少 2 个字开始搜索。' : `没有找到包含“${data.query}”的转录。`, 'search-hint')); return; }
    data.results.forEach((item) => {
      const group = el('div', null, 'search-group');
      const head = el('a', null, 'search-item search-head'); head.href = `/tasks/${encodeURIComponent(item.task_id)}`;
      head.append(el('span', '▤', 'search-badge'), el('span', item.title || '未命名任务', 'search-title-text'));
      group.append(head);
      item.hits.forEach((hit) => {
        const row = el('a', null, 'search-item search-hit'); row.href = `/tasks/${encodeURIComponent(item.task_id)}#t=${Math.floor(hit.start)}`;
        const snippet = el('span', null, 'search-snip'); snippet.append(...highlightMatch(hit.text, data.query));
        row.append(el('span', formatClock(hit.start), 'search-time'), snippet); group.append(row);
      });
      searchResults.append(group);
    });
  }
  if (searchOverlay) {
    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer); const query = searchInput.value.trim();
      if (query.length < 2) { renderSearch({ query, results: [] }); return; }
      const seq = ++searchSeq;
      searchTimer = window.setTimeout(async () => {
        try { const data = await api(`/api/search?q=${encodeURIComponent(query)}`, { silent401: true }); if (seq === searchSeq) renderSearch(data); }
        catch (error) { if (seq === searchSeq) searchResults.replaceChildren(el('p', `搜索失败：${error.message}`, 'search-hint')); }
      }, 280);
    });
    $$('[data-search]').forEach((button) => button.addEventListener('click', openSearch));
    $('#search-close').addEventListener('click', closeSearch);
    searchOverlay.addEventListener('click', (event) => { if (event.target === searchOverlay) closeSearch(); });
    searchOverlay.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab') return;
      const items = [...searchOverlay.querySelectorAll('input,button,a[href]')].filter((item) => !item.disabled && !item.hidden);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
  }

  setView(viewFromLocation(), false);
  // 导航双态:离开首屏顶部才让 sticky 导航浮出玻璃底。用哨兵元素而不是监听 scroll,
  // 后者每帧都要读一次布局,滚动会发涩。
  (function watchHeaderStick() {
    const header = document.querySelector('.site-header');
    if (!header || !window.IntersectionObserver) return;
    const sentinel = document.createElement('div');
    sentinel.setAttribute('aria-hidden', 'true');
    sentinel.style.cssText = 'position:absolute;top:0;left:0;width:1px;height:72px;pointer-events:none';
    document.body.prepend(sentinel);
    new IntersectionObserver(([entry]) => {
      header.toggleAttribute('data-stuck', !entry.isIntersecting);
    }, { threshold: 0 }).observe(sentinel);
  })();

  if (location.hash === '#new') {
    history.replaceState({ view: 'home' }, '', '#home');
    window.setTimeout(() => focusImport('upload', false), 0);
  }
  loadTasks();
})();

// Touch device helper
if (window.matchMedia && window.matchMedia('(hover:none) and (pointer:coarse)').matches) {
  const urlInput = document.getElementById('url-input');
  if (urlInput) urlInput.placeholder = '粘贴 Bilibili 链接';
}
