(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const state = { tasks: [], filter: 'mine', pollTimer: null, recorder: null, stream: null, chunks: [], recordStarted: 0, clockTimer: null };
  const statusNames = { pending: '等待处理', processing: '正在转录', success: '转录完成', failed: '处理失败' };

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

  $$('[data-focus-import]').forEach((button) => button.addEventListener('click', () => {
    activateImportTab($('#tab-upload'));
    $('#import-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
    window.setTimeout(() => $('#drop-zone').focus(), 350);
    closeMenu();
  }));
  $$('[data-unavailable]').forEach((button) => button.addEventListener('click', () => toast(button.dataset.unavailable, 'info')));

  const menu = $('#sidebar');
  function closeMenu() { menu.classList.remove('open'); $('#menu-toggle').setAttribute('aria-expanded', 'false'); $('#sidebar-scrim').hidden = true; }
  $('#menu-toggle').addEventListener('click', () => {
    const opening = !menu.classList.contains('open'); menu.classList.toggle('open', opening);
    $('#menu-toggle').setAttribute('aria-expanded', String(opening)); $('#sidebar-scrim').hidden = !opening;
    if (opening) $('.new-video', menu).focus();
  });
  $('#sidebar-scrim').addEventListener('click', closeMenu);
  $$('#sidebar .nav-item').forEach((el) => el.addEventListener('click', () => closeMenu()));
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { closeMenu(); closeSearch(); }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); openSearch(); }
  });

  function validateURL(value) {
    if (!value.trim()) return '请输入公开视频或音频链接';
    try {
      const parsed = new URL(value.trim());
      if (!['http:', 'https:'].includes(parsed.protocol)) return '链接必须以 http:// 或 https:// 开头';
      if (parsed.username || parsed.password) return '链接不能包含登录凭据';
      return '';
    } catch (_) { return '请输入有效的完整链接'; }
  }

  $('#url-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('#url-input'); const error = validateURL(input.value);
    $('#url-error').textContent = error; input.classList.toggle('invalid', Boolean(error));
    if (error) { input.focus(); return; }
    const button = $('#url-submit'); button.disabled = true; button.textContent = '正在提交…';
    try {
      const task = await api('/api/tasks/url', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: input.value.trim(), language: 'auto' }) });
      input.value = ''; watchTask(task.id); loadTasks(true); return;
    } catch (error_) { $('#url-error').textContent = error_.message; input.classList.add('invalid'); toast(error_.message, 'error'); }
    finally { button.disabled = false; button.textContent = '获取转录 →'; }
  });
  $('#url-input').addEventListener('input', () => { $('#url-error').textContent = ''; $('#url-input').classList.remove('invalid'); });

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
  function stageLabel(progress) {
    for (const stage of PIPELINE_STAGES) if (progress < stage.lt) return stage.label;
    return '完成';
  }
  function watchTask(id) {
    clearTimeout(state.watchTimer);
    state.watchId = id;
    const box = $('#pipeline-watch');
    box.hidden = false;
    box.innerHTML = `<div class="pw-head"><strong id="pw-title">正在解析…</strong><span id="pw-pct">0%</span></div><div class="pw-track"><i id="pw-fill"></i></div><div id="pw-stage" class="pw-stage">排队中…</div><ol id="pw-steps" class="pw-steps">${PIPELINE_STAGES.map((s) => `<li data-lt="${s.lt}">${s.label}</li>`).join('')}</ol><p class="pw-note">完成后自动进入详情页；先干别的也行，任务在后台继续跑。</p><div id="pw-failed" class="pw-failed" hidden><p id="pw-error"></p><button type="button" id="pw-retry" class="primary-button">重试</button></div>`;
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    pollWatch();
  }
  async function pollWatch() {
    const id = state.watchId; if (!id) return;
    let task;
    try { task = await api(`/api/tasks/${encodeURIComponent(id)}`); }
    catch (_) { state.watchTimer = window.setTimeout(pollWatch, 3000); return; }
    if (id !== state.watchId) return;
    renderWatch(task);
    if (task.status === 'success') { location.href = `/tasks/${encodeURIComponent(id)}`; return; }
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
    if (task.status === 'pending') { const pos = Number(task.queue_position) || 0; stageCopy = pos ? `排队中 · 第 ${pos} 位` : '排队中…'; }
    else if (task.status === 'failed') stageCopy = '处理失败';
    else if (task.status === 'success') stageCopy = '完成，正在打开详情页…';
    else stageCopy = `${stageLabel(progress)}…`;
    $('#pw-stage').textContent = stageCopy;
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
    if (failed) $('#pw-error').textContent = task.error || '处理失败，可重试。';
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
  function sourceName(type) { return ({ upload: '本地上传', youtube: 'YouTube', bilibili: 'Bilibili', douyin: '抖音', recording: '浏览器录制', demo: '演示' })[type] || '媒体'; }
  function formatDate(value) { const date = new Date(value); return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date); }

  function taskCard(task) {
    const status = ['pending', 'processing', 'success', 'failed'].includes(task.status) ? task.status : 'pending';
    const progress = Math.max(0, Math.min(100, Number(task.progress) || 0));
    const attempts = Math.max(0, Number(task.attempts) || 0);
    let queueCopy = '';
    if (status === 'pending') {
      const position = Math.max(0, Number(task.queue_position) || 0);
      queueCopy = task.queue_stage === 'requeued' ? `恢复排队${position ? ` · 第 ${position} 位` : ''}` : `排队中${position ? ` · 第 ${position} 位` : ''}`;
    } else if (status === 'processing') {
      queueCopy = `${stageLabel(progress)} · ${progress}%${attempts > 1 ? ` · 第 ${attempts} 次` : ''}`;
    }
    const actionable = status === 'success' ? `<a class="open-task" href="/tasks/${encodeURIComponent(task.id)}">查看转录</a>` : '';
    const retry = status === 'failed' && task.source_type !== 'demo' ? `<button type="button" data-action="retry">重试</button>` : '';
    const previewInner = `<span class="status-pill ${status}">${statusNames[status]}</span>`;
    const preview = status === 'success' ? `<a class="task-preview" href="/tasks/${encodeURIComponent(task.id)}" aria-label="查看转录">${previewInner}</a>` : `<div class="task-preview">${previewInner}</div>`;
    return `<article class="task-card" data-task-id="${escapeText(task.id)}">${preview}<div class="task-body"><h3 class="task-title" title="${escapeText(task.title)}">${escapeText(task.title)}</h3><div class="task-meta"><span>${sourceName(task.source_type)}</span><time>${formatDate(task.created_at)}</time></div>${queueCopy ? `<p class="queue-copy">${escapeText(queueCopy)}</p>` : ''}${status === 'pending' || status === 'processing' ? `<div class="card-progress" aria-label="处理进度 ${progress}%"><i style="width:${progress}%"></i></div>` : ''}${task.error ? `<p class="task-error" title="${escapeText(task.error)}">${escapeText(task.error)}</p>` : ''}<div class="task-actions">${actionable}${retry}<button type="button" data-action="delete">删除</button></div></div></article>`;
  }

  function renderTasks() {
    let tasks = state.tasks;
    if (state.filter === 'examples') tasks = tasks.filter((task) => task.source_type === 'demo');
    if (state.filter === 'mine') tasks = tasks.filter((task) => task.source_type !== 'demo');
    $('#task-grid').innerHTML = tasks.map(taskCard).join(''); $('#task-grid').setAttribute('aria-busy', 'false');
    $('#empty-state').hidden = tasks.length > 0; $('#task-grid').hidden = tasks.length === 0;
    $('#task-status').textContent = `已显示 ${tasks.length} 个任务`;
  }

  function showMine() {
    state.filter = 'mine';
    $$('.file-tab').forEach((item) => { const active = item.dataset.filter === 'mine'; item.classList.toggle('active', active); item.setAttribute('aria-selected', String(active)); });
    $('.all-files').classList.remove('active');
  }
  async function loadTasks(silent = false) {
    try {
      state.tasks = await api('/api/tasks', silent ? { silent401: true } : {});
      const sig = JSON.stringify(state.tasks.map((t) => [t.id, t.status, t.progress, t.queue_position, t.queue_stage, t.error, t.title, t.source_type]));
      if (sig !== state._sig) { state._sig = sig; renderTasks(); }
      const active = state.tasks.some((task) => task.status === 'pending' || task.status === 'processing');
      clearTimeout(state.pollTimer); if (active) state.pollTimer = window.setTimeout(() => loadTasks(true), 2000);
    } catch (error) {
      $('#task-grid').setAttribute('aria-busy', 'false');
      if (error.message === '需要登录') { clearTimeout(state.pollTimer); toast('登录已过期，请刷新页面后重新登录', 'error'); }
      else if (!silent) toast(`无法加载文件：${error.message}`, 'error');
    }
  }

  $('#task-grid').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-action]'); if (!button) return;
    const card = button.closest('[data-task-id]'); const id = card.dataset.taskId;
    if (button.dataset.action === 'delete' && !window.confirm('确定删除这个任务吗？上传的媒体也会一并移除。')) return;
    button.disabled = true;
    try {
      if (button.dataset.action === 'retry') { await api(`/api/tasks/${encodeURIComponent(id)}/retry`, { method: 'POST' }); toast('任务已重新进入处理队列', 'success'); }
      if (button.dataset.action === 'delete') { await api(`/api/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' }); toast('任务已删除', 'success'); }
      await loadTasks();
    } catch (error) { toast(error.message, 'error'); button.disabled = false; }
  });
  $$('.file-tab').forEach((tab, index, tabs) => tab.addEventListener('click', () => {
    tabs.forEach((item) => { const active = item === tab; item.classList.toggle('active', active); item.setAttribute('aria-selected', String(active)); item.tabIndex = active ? 0 : -1; });
    $('.all-files').classList.remove('active');
    state.filter = tab.dataset.filter; renderTasks();
  }));
  $('.all-files').addEventListener('click', () => { state.filter = 'all'; $$('.file-tab').forEach((item) => { item.classList.remove('active'); item.setAttribute('aria-selected', 'false'); }); $('.all-files').classList.add('active'); renderTasks(); });
  $('#refresh-tasks').addEventListener('click', async () => { await loadTasks(); toast('文件列表已刷新', 'success', 2200); });
  $('#logout-button').addEventListener('click', async () => {
    await fetch('/api/logout', { method: 'POST' });
    location.href = '/login';
  });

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
  function openSearch() { if (!searchOverlay) return; searchOverlay.hidden = false; searchInput.focus(); searchInput.select(); closeMenu(); }
  function closeSearch() { if (searchOverlay) searchOverlay.hidden = true; }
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
  }

  loadTasks();
})();
