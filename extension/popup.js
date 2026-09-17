'use strict';

const $ = (selector) => document.querySelector(selector);
const {
  extractPlatformURL,
  platformForURL,
  currentPagePlatform,
  videoKey,
  meta: platformMeta,
} = globalThis.vtPopupPlatforms;
let activeTab = null;
let resultTask = null;
let currentTask = null;
let lastJobState = null;
let activePlatform = '';
let activeImportMode = 'none';
let pollTimer = null;
let currentTaskPollTimer = null;
let resultTaskPollTimer = null;
let currentTaskPollInFlight = false;
let resultTaskPollInFlight = false;
let backgroundJobActive = false;

function statusClass(node) {
  if (node.id === 'link-status') return 'form-status';
  if (node.id === 'page-status') return 'current-status';
  return 'status';
}

function setStatus(node, message, type = '') {
  node.textContent = message;
  node.className = `${statusClass(node)} ${type}`.trim();
  node.setAttribute('role', type === 'error' ? 'alert' : 'status');
  node.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
}

function platformLabel(platform) {
  const meta = platformMeta(platform);
  return meta ? meta.label : '视频';
}

function randomJobId(platform) {
  const randomPart = crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2);
  return `${platform}-${Date.now()}-${randomPart}`;
}

function setActionAvailability() {
  $('#start-link').disabled = backgroundJobActive;
  $('#import-current').disabled = !activePlatform || activeImportMode === 'none' || activeImportMode === 'running'
    || (backgroundJobActive && activeImportMode !== 'existing');
}

function taskURL(task) {
  const taskId = String(task && (task.taskId || task.id) || '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(taskId)) return '';
  try {
    const base = new URL(String(task && task.workbenchBase || ''));
    if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) return '';
    return `${base.origin}/tasks/${encodeURIComponent(taskId)}`;
  } catch (_) {
    return '';
  }
}

function openTask(task) {
  const url = taskURL(task);
  if (url) chrome.tabs.create({ url });
}

function currentMatchesState(state) {
  if (!activeTab || !activePlatform || !state || state.platform !== activePlatform) return false;
  const currentKey = videoKey(activeTab.url || '');
  const stateKey = videoKey(state.sourceUrl || '');
  return Boolean(currentKey && stateKey && currentKey === stateKey);
}

function taskProgress(task) {
  if (task && task.status === 'success') return 100;
  return Math.max(0, Math.min(99, Number.parseInt(task && task.progress, 10) || 0));
}

function statusSentence(value) {
  return String(value || '').trim().replace(/[。！？.!?]+$/u, '');
}

function renderProgress(kind, task, visible) {
  const track = $(`#${kind}-progress`);
  const fill = $(`#${kind}-progress-fill`);
  const progress = taskProgress(task);
  track.hidden = !visible;
  track.setAttribute('aria-valuenow', String(progress));
  track.dataset.indeterminate = String(visible && progress === 0);
  fill.style.width = progress ? `${progress}%` : '';
}

function stopCurrentTaskPolling() {
  if (currentTaskPollTimer) clearInterval(currentTaskPollTimer);
  currentTaskPollTimer = null;
  currentTaskPollInFlight = false;
}

function stopResultTaskPolling() {
  if (resultTaskPollTimer) clearInterval(resultTaskPollTimer);
  resultTaskPollTimer = null;
  resultTaskPollInFlight = false;
}

function showCurrentTask(task, workbenchBase) {
  currentTask = {
    taskId: task.id || task.taskId,
    workbenchBase: workbenchBase || task.workbenchBase,
    status: task.status || 'pending',
    stage: task.stage || '',
    progress: taskProgress(task),
  };
  const label = platformLabel(activePlatform);
  if (lastJobState && lastJobState.taskId === currentTask.taskId) {
    backgroundJobActive = ['pending', 'processing'].includes(currentTask.status);
    $('#job-result').hidden = true;
    stopResultTaskPolling();
    resultTask = null;
    renderProgress('job', null, false);
  }
  if (currentTask.status === 'success') {
    stopCurrentTaskPolling();
    activeImportMode = 'existing';
    $('#import-current').textContent = `查看 ${label} 任务`;
    setStatus($('#page-status'), '转录、章节和 AI 笔记已经完成，可以进入详情页。', 'success');
    renderProgress('current', currentTask, false);
  } else if (currentTask.status === 'failed') {
    stopCurrentTaskPolling();
    activeImportMode = 'background';
    $('#import-current').textContent = '重新转录当前视频';
    setStatus($('#page-status'), '任务处理失败，可以重新发起。', 'error');
    renderProgress('current', currentTask, false);
  } else {
    activeImportMode = 'running';
    const progress = taskProgress(currentTask);
    $('#import-current').textContent = progress ? `正在处理 ${progress}%` : '等待工作台处理';
    const stage = statusSentence(currentTask.stage || (currentTask.status === 'pending' ? '任务正在排队' : '工作台正在处理转录'));
    setStatus($('#page-status'), `${stage}。全部完成后才可进入详情页。`);
    renderProgress('current', currentTask, true);
    startCurrentTaskPolling();
  }
  setActionAvailability();
}

async function refreshCurrentTaskStatus() {
  if (currentTaskPollInFlight || !currentTask || !['pending', 'processing'].includes(currentTask.status)) return;
  currentTaskPollInFlight = true;
  const taskId = currentTask.taskId;
  try {
    const result = await chrome.runtime.sendMessage({ type: 'VT_TASK_STATUS', taskId });
    if (!currentTask || currentTask.taskId !== taskId) return;
    if (result && result.ok && result.task) {
      showCurrentTask(result.task, result.workbenchBase || currentTask.workbenchBase);
    } else if (result && result.code === 'TASK_NOT_FOUND') {
      stopCurrentTaskPolling();
      if (lastJobState && lastJobState.taskId === taskId) backgroundJobActive = false;
      currentTask = null;
      activeImportMode = 'background';
      $('#import-current').textContent = '重新转录当前视频';
      setStatus($('#page-status'), result.message || '原任务已清理，可以重新转录。');
      renderProgress('current', null, false);
      setActionAvailability();
    }
  } catch (_) { /* Keep the last trustworthy state and poll again. */ }
  finally { currentTaskPollInFlight = false; }
}

function startCurrentTaskPolling() {
  if (currentTaskPollTimer) return;
  currentTaskPollTimer = setInterval(() => refreshCurrentTaskStatus(), 1200);
}

function showBackgroundTask(task, state) {
  resultTask = {
    ...state,
    taskId: task.id || task.taskId || state.taskId,
    status: task.status || 'pending',
    stage: task.stage || '',
    progress: taskProgress(task),
  };
  backgroundJobActive = ['pending', 'processing'].includes(resultTask.status);
  const label = platformLabel(state.platform);
  if (resultTask.status === 'success') {
    stopResultTaskPolling();
    $('#job-title').textContent = `${label} 转录完成`;
    setStatus($('#job-status'), '转录、章节和 AI 笔记已经完成，可以进入详情页。', 'success');
    renderProgress('job', resultTask, false);
    $('#open-task').textContent = '查看已完成任务';
    $('#open-task').hidden = false;
  } else if (resultTask.status === 'failed') {
    stopResultTaskPolling();
    $('#job-title').textContent = `${label} 处理失败`;
    setStatus($('#job-status'), '任务未能完成，请重新提交原视频。', 'error');
    renderProgress('job', resultTask, false);
    $('#open-task').hidden = true;
  } else {
    $('#job-title').textContent = `${label} 正在处理`;
    const stage = statusSentence(resultTask.stage || state.message || '工作台正在处理任务');
    setStatus($('#job-status'), `${stage}。完成后才能查看详情。`);
    renderProgress('job', resultTask, true);
    $('#open-task').hidden = true;
    startResultTaskPolling();
  }
  setActionAvailability();
}

async function refreshResultTaskStatus() {
  if (resultTaskPollInFlight || !resultTask || !['pending', 'processing'].includes(resultTask.status)) return;
  resultTaskPollInFlight = true;
  const taskId = resultTask.taskId;
  try {
    const result = await chrome.runtime.sendMessage({ type: 'VT_TASK_STATUS', taskId });
    if (!resultTask || resultTask.taskId !== taskId) return;
    if (result && result.ok && result.task) showBackgroundTask(result.task, resultTask);
    else if (result && result.code === 'TASK_NOT_FOUND') {
      stopResultTaskPolling();
      backgroundJobActive = false;
      $('#open-task').hidden = true;
      renderProgress('job', null, false);
      setStatus($('#job-status'), result.message || '任务已不存在，请重新提交。', 'error');
      setActionAvailability();
    }
  } catch (_) { /* Keep the last trustworthy state and poll again. */ }
  finally { resultTaskPollInFlight = false; }
}

function startResultTaskPolling() {
  if (resultTaskPollTimer) return;
  resultTaskPollTimer = setInterval(() => refreshResultTaskStatus(), 1200);
}

function renderJob(state) {
  lastJobState = state;
  const section = $('#job-result');
  if (!state) {
    section.hidden = true;
    stopResultTaskPolling();
    resultTask = null;
    renderProgress('job', null, false);
    backgroundJobActive = false;
    setActionAvailability();
    return;
  }
  section.hidden = false;
  const active = ['waiting', 'importing', 'attention'].includes(state.state)
    || (state.state === 'success' && ['pending', 'processing'].includes(state.taskStatus));
  backgroundJobActive = active;
  if (currentMatchesState(state)) {
    section.hidden = true;
    if (state.state === 'success' && state.taskId) {
      showCurrentTask({
        taskId: state.taskId,
        status: state.taskStatus || 'pending',
        stage: state.message || '',
        progress: state.taskProgress || 0,
      }, state.workbenchBase);
    } else if (active) {
      currentTask = null;
      stopCurrentTaskPolling();
      activeImportMode = 'running';
      $('#import-current').textContent = '正在转录当前视频';
      setStatus($('#page-status'), state.message || '正在后台处理当前视频…');
      renderProgress('current', null, true);
      setActionAvailability();
    } else if (state.state === 'error') {
      currentTask = null;
      stopCurrentTaskPolling();
      activeImportMode = 'background';
      $('#import-current').textContent = '重新转录当前视频';
      setStatus($('#page-status'), state.message || '转录失败，可以重新尝试。', 'error');
      renderProgress('current', null, false);
      setActionAvailability();
    }
    if ((state.state === 'success' || !active) && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    return;
  }
  if (state.state === 'success' && state.taskId) {
    showBackgroundTask({
      taskId: state.taskId,
      status: state.taskStatus || 'pending',
      stage: state.message || '',
      progress: state.taskProgress || 0,
    }, state);
    setActionAvailability();
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    return;
  }
  const type = state.state === 'success' ? 'success' : state.state === 'error' || state.state === 'attention' ? 'error' : '';
  $('#job-title').textContent = `${platformLabel(state.platform)} 后台任务`;
  setStatus($('#job-status'), state.message || '正在后台处理…', type);
  stopResultTaskPolling();
  resultTask = null;
  renderProgress('job', null, false);
  $('#open-task').hidden = true;
  setActionAvailability();
  if (!active && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

async function loadJobState() {
  const result = await chrome.runtime.sendMessage({ type: 'VT_POPUP_STATE' });
  if (result && result.ok) {
    renderJob(result.state);
    return result.state;
  }
  return null;
}

function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(() => loadJobState().catch(() => {}), 800);
}

function cleanVideoTitle(value, platform) {
  let title = String(value || '').trim();
  if (platform === 'youtube') title = title.replace(/\s*-\s*YouTube\s*$/i, '').trim();
  if (platform === 'bilibili') title = title.replace(/[_\s-]*(?:哔哩哔哩(?:_bilibili)?|bilibili)\s*$/i, '').trim();
  if (platform === 'douyin') title = title.replace(/\s*-\s*抖音\s*$/i, '').trim();
  return title || `${platformLabel(platform)} 当前视频`;
}

function revealCurrentVideo(platform) {
  const meta = platformMeta(platform);
  const label = meta.label;
  $('#current-import').hidden = false;
  $('#method-divider').hidden = false;
  $('.popup').classList.add('has-current');
  $('#current-mark').textContent = meta.mark;
  $('#current-mark').classList.toggle('douyin', platform === 'douyin');
  $('#current-mark').classList.toggle('bilibili', platform === 'bilibili');
  $('#current-mark').classList.toggle('xiaoe', platform === 'xiaoe');
  $('#current-kicker').textContent = `当前 ${label} 视频`;
  $('#current-title').textContent = cleanVideoTitle(activeTab && activeTab.title, platform);
  $('#import-current').textContent = '转录当前视频';
  renderProgress('current', null, false);
  $('#link-input').placeholder = '粘贴另一个视频链接或分享文案';
}

function useCurrentMode(mode, message, type = mode === 'page' ? 'success' : '') {
  stopCurrentTaskPolling();
  currentTask = null;
  activeImportMode = mode;
  $('#import-current').textContent = '转录当前视频';
  renderProgress('current', null, false);
  setStatus($('#page-status'), message, type);
  setActionAvailability();
}

async function lookupCurrentTask() {
  try {
    const result = await chrome.runtime.sendMessage({
      type: 'VT_TASK_LOOKUP',
      platform: activePlatform,
      url: activeTab.url,
    });
    if (result && result.ok && result.found && result.task && result.task.id) {
      showCurrentTask(result.task, result.workbenchBase);
      return true;
    }
  } catch (_) { /* A lookup failure must not remove the normal import path. */ }
  return false;
}

async function inspectConnection() {
  try {
    const state = await chrome.runtime.sendMessage({ type: 'VT_POPUP_CONNECTION' });
    const configured = Boolean(state && state.ok && state.configured);
    $('#connection-state').textContent = configured ? '工作台已连接' : '需要连接工作台';
    $('#connection-state').className = `connection-state ${configured ? 'connected' : 'attention'}`;
  } catch (_) {
    $('#connection-state').textContent = '连接状态未知';
  }
}

async function inspectTab() {
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = activeTab && activeTab.url || '';
  const detectedPlatform = currentPagePlatform(url);
  if (!activeTab || !activeTab.id || !detectedPlatform) {
    stopCurrentTaskPolling();
    activePlatform = '';
    activeImportMode = 'none';
    $('#current-import').hidden = true;
    $('#method-divider').hidden = true;
    $('.popup').classList.remove('has-current');
    setActionAvailability();
    if (!backgroundJobActive) $('#link-input').focus({ preventScroll: true });
    return;
  }

  activePlatform = detectedPlatform;
  activeImportMode = 'none';
  currentTask = null;
  revealCurrentVideo(activePlatform);
  setStatus($('#page-status'), '正在检查这个视频是否已有任务…');
  setActionAvailability();

  if (await lookupCurrentTask()) return;
  if (lastJobState && currentMatchesState(lastJobState)) {
    renderJob(lastJobState);
    if (activeImportMode === 'running' || activeImportMode === 'existing') return;
  }
  setStatus($('#page-status'), '正在连接当前页面…');

  if (activePlatform === 'youtube') {
    const bridge = globalThis.vtPopupBridge
      ? await globalThis.vtPopupBridge.ensureYouTube(activeTab.id)
      : { ok: false };
    if (bridge && bridge.ok) {
      useCurrentMode('page', bridge.repaired
        ? '页面连接已自动恢复，可以直接读取字幕。'
        : '已连接当前页面，可以直接读取字幕。');
      return;
    }
    useCurrentMode('background', '可在后台读取当前链接，无需刷新页面。');
    return;
  }

  if (activePlatform === 'bilibili') {
    useCurrentMode('background', '已识别当前 B 站视频，可以直接送入工作台。', 'success');
    return;
  }

  if (activePlatform === 'xiaoe') {
    try {
      const state = await chrome.tabs.sendMessage(activeTab.id, { type: 'VT_GET_XIAOE_STATE' });
      if (state && state.ok && state.isXiaoeVideo) {
        useCurrentMode('page', state.mediaReady
          ? '已读到独立音频轨，可以直接导入，无需播放视频。'
          : '已连接当前页面，正在等待独立音频轨。');
        return;
      }
    } catch (_) { /* Old pages need one refresh to load the new content script. */ }
    useCurrentMode('none', '请刷新当前小鹅通视频页，再打开扩展开始转录。', 'error');
    return;
  }

  try {
    const state = await chrome.tabs.sendMessage(activeTab.id, { type: 'VT_GET_DOUYIN_STATE' });
    if (state && state.ok && state.isDouyinVideo) {
      useCurrentMode('page', '已连接当前页面，可以读取独立音频轨。');
      return;
    }
  } catch (_) { /* Use the background URL flow for an older open tab. */ }
  useCurrentMode('background', '可在后台读取当前链接，无需刷新页面。');
}

async function startBackgroundImport(platform, url, source) {
  const fromCurrent = source === 'current';
  const button = fromCurrent ? $('#import-current') : $('#start-link');
  backgroundJobActive = true;
  setActionAvailability();
  button.setAttribute('aria-busy', 'true');
  const status = fromCurrent ? $('#page-status') : $('#link-status');
  setStatus(status, platform === 'bilibili'
    ? '正在向工作台提交 B 站视频…'
    : `正在后台读取 ${platformLabel(platform)} 视频…`);
  try {
    const result = await chrome.runtime.sendMessage({
      type: platformMeta(platform).startMessage,
      url,
      jobId: randomJobId(platform),
      entry: source,
      ...(platform === 'bilibili' && fromCurrent ? { tabId: activeTab.id } : {}),
    });
    if (!result || !result.ok) throw new Error(result && result.message || '无法开始转录。');
    if (!fromCurrent) $('#link-input').value = '';
    setStatus(status, result.message || '已在后台开始读取，可以关闭此窗口。', 'success');
    await loadJobState();
    startPolling();
    return true;
  } catch (error) {
    backgroundJobActive = false;
    setStatus(status, error.message || '无法开始转录。', 'error');
    await loadJobState().catch(() => {});
    setActionAvailability();
    return false;
  } finally {
    button.setAttribute('aria-busy', 'false');
  }
}

$('#link-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = $('#link-input');
  const url = extractPlatformURL(input.value);
  if (!url) {
    setStatus($('#link-status'), '没有找到支持的 YouTube、B 站、抖音或小鹅通链接。', 'error');
    input.focus();
    return;
  }
  await startBackgroundImport(platformForURL(url), url, 'link');
});

$('#link-input').addEventListener('input', () => {
  const url = extractPlatformURL($('#link-input').value);
  if (!$('#link-input').value.trim()) {
    setStatus($('#link-status'), '粘贴内容只用于识别视频链接。');
  } else if (url) {
    setStatus($('#link-status'), `已识别 ${platformLabel(platformForURL(url))} 链接。`, 'success');
  } else {
    setStatus($('#link-status'), '继续粘贴完整链接或分享文案。');
  }
});

$('#import-current').addEventListener('click', async () => {
  if (!activeTab || !activeTab.id || !activePlatform) return;
  if (activeImportMode === 'existing') {
    // 小鹅通旧任务也要重新读取一次当前页面的短期 HLS，才能在详情页恢复画面。
    // 后端会命中同源去重，不会重新创建或转录任务。
    if (activePlatform !== 'xiaoe') {
      openTask(currentTask);
      return;
    }
  }
  if (backgroundJobActive) return;
  if (activeImportMode === 'background') {
    await startBackgroundImport(activePlatform, activeTab.url, 'current');
    return;
  }

  const button = $('#import-current');
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  setStatus($('#page-status'), activePlatform === 'douyin'
    ? '正在读取独立音频轨并导入工作台…'
    : activePlatform === 'xiaoe' ? '正在读取独立音频轨并导入工作台…' : '正在读取字幕并导入工作台…');

  let result;
  try {
    result = await chrome.tabs.sendMessage(activeTab.id, {
      type: activePlatform === 'douyin' ? 'VT_DOUYIN_EXTRACT'
        : activePlatform === 'xiaoe' ? 'VT_XIAOE_EXTRACT' : 'VT_EXTRACT',
    });
  } catch (_) {
    button.setAttribute('aria-busy', 'false');
    activeImportMode = 'background';
    await startBackgroundImport(activePlatform, activeTab.url, 'current');
    return;
  }

  try {
    if (!result || !result.ok) throw new Error(result && result.message || '导入失败。');
    if (activePlatform === 'xiaoe') {
      // The content bridge asks the background worker to navigate this same tab after
      // sendResponse. Keeping navigation out of the popup makes dismissal race-safe.
      return;
    }
    showCurrentTask({ taskId: result.taskId, status: result.taskStatus || 'pending' }, result.workbenchBase);
  } catch (error) {
    setStatus($('#page-status'), error.message || '导入失败。', 'error');
    setActionAvailability();
  } finally {
    button.setAttribute('aria-busy', 'false');
  }
});

$('#open-task').addEventListener('click', () => {
  if (resultTask && resultTask.status === 'success') openTask(resultTask);
});

$('#open-workbench').addEventListener('click', async () => {
  const settings = await chrome.storage.local.get({ workbenchBase: 'https://vt.0798520.xyz' });
  let base = 'https://vt.0798520.xyz';
  try {
    const candidate = new URL(String(settings.workbenchBase || base));
    if (['http:', 'https:'].includes(candidate.protocol) && !candidate.username && !candidate.password) base = candidate.origin;
  } catch (_) { /* Keep the local default. */ }
  chrome.tabs.create({ url: base });
});

$('#settings').addEventListener('click', () => chrome.runtime.openOptionsPage());

Promise.all([inspectConnection(), loadJobState().catch(() => null)]).then(([, state]) => {
  if (state && ['waiting', 'importing', 'attention'].includes(state.state)) startPolling();
  return inspectTab();
}).catch(() => {
  if (activePlatform && activeTab && activeTab.url) {
    useCurrentMode('background', '可在后台读取当前链接，无需刷新页面。');
  }
});
