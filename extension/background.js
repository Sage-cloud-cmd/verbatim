'use strict';

if (typeof importScripts === 'function') importScripts('bilibili-subtitles.js');

// 对外发布包的默认工作台。localhost 仍在 manifest 内，供开发时手动切换。
const DEFAULT_WORKBENCH = 'https://vt.0798520.xyz';
const YOUTUBE_HOSTS = new Set(['www.youtube.com', 'm.youtube.com', 'youtube.com']);
const YOUTUBE_LAUNCH_HOSTS = new Set([...YOUTUBE_HOSTS, 'youtu.be']);
const BILIBILI_LAUNCH_HOSTS = new Set([
  'www.bilibili.com', 'm.bilibili.com', 'bilibili.com', 'b23.tv', 'www.b23.tv',
]);
const DOUYIN_PAGE_HOSTS = new Set(['www.douyin.com', 'm.douyin.com', 'douyin.com']);
const DOUYIN_LAUNCH_HOSTS = new Set([...DOUYIN_PAGE_HOSTS, 'v.douyin.com']);
const YOUTUBE_PENDING_PREFIX = 'youtubePending:';
const DOUYIN_PENDING_PREFIX = 'douyinPending:';
const DOUYIN_TASKS_KEY = 'douyinTasks';
const XIAOE_PENDING_PREFIX = 'xiaoePending:';
const XIAOE_REFRESH_PREFIX = 'xiaoeRefresh:';
const XIAOE_PLAYBACK_PREFIX = 'xiaoePlayback:';
// 小鹅通临时流地址自带腾讯云防盗链签名,过期时刻写在 query 的 `t` 里(十六进制 UNIX 秒)。
// 旧代码硬编码 4 小时,比签名真实有效期(实测约 12 小时)还短,白白丢掉可用时间。现在以签名
// 自报的时刻为准,解析不出时才回退到保守的 4 小时,并用上限兜住畸形值造成的"永不过期"。
const XIAOE_PLAYBACK_FALLBACK_TTL_MS = 4 * 60 * 60 * 1000;
const XIAOE_PLAYBACK_MAX_TTL_MS = 24 * 60 * 60 * 1000;
const POPUP_IMPORT_KEY = 'popupImport';
const xiaoeImportLocks = new Set();

function normaliseWorkbench(value) {
  const url = new URL((value || DEFAULT_WORKBENCH).trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('工作台地址必须是不含账号密码的 http(s) 地址。');
  }
  return url.origin;
}

function isYouTubeWatchUrl(value) {
  try {
    const url = new URL(value);
    return YOUTUBE_HOSTS.has(url.hostname) && url.pathname === '/watch' && Boolean(url.searchParams.get('v'));
  } catch (_) {
    return false;
  }
}

function isDouyinVideoUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && DOUYIN_PAGE_HOSTS.has(url.hostname)
      && /^\/video\/[0-9]{8,32}\/?$/.test(url.pathname);
  } catch (_) {
    return false;
  }
}

function isXiaoeVideoUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      && /^[^.]+\.h5\.xet\.pomoho\.com$/i.test(url.hostname)
      && /^\/p\/course\/video\/v_[0-9A-Za-z_-]{6,80}\/?$/.test(url.pathname);
  } catch (_) {
    return false;
  }
}

function normaliseXiaoePlaybackUrl(value, { optional = false } = {}) {
  const text = String(value || '').trim();
  if (!text && optional) return '';
  if (!text || text.length > 12_000) throw new Error('小鹅通临时视频地址无效。');
  const url = new URL(text);
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')
    || url.hostname.toLowerCase() !== 'encrypt-k-vod.xet.tech'
    || !url.pathname.toLowerCase().endsWith('.m3u8')
    || !url.pathname.toLowerCase().includes('/drm/')) {
    throw new Error('小鹅通页面没有提供可信的临时视频流。');
  }
  return url.href;
}

function isPanelPageUrl(value) {
  return isYouTubeWatchUrl(value) || isDouyinVideoUrl(value);
}

function normaliseXiaoeLaunchUrl(value) {
  const url = new URL(String(value || '').trim());
  if (!isXiaoeVideoUrl(url.href)) throw new Error('请打开具体的小鹅通视频播放页后再开始转录。');
  return url.toString();
}

function normaliseYouTubeLaunchUrl(value) {
  const url = new URL(String(value || '').trim());
  if (!['http:', 'https:'].includes(url.protocol) || !YOUTUBE_LAUNCH_HOSTS.has(url.hostname)
    || url.username || url.password || (url.port && !['80', '443'].includes(url.port))) {
    throw new Error('只能打开不含凭据的 YouTube 视频链接。');
  }
  let videoId = '';
  if (url.hostname === 'youtu.be') {
    videoId = url.pathname.split('/').filter(Boolean)[0];
  } else if (url.pathname === '/watch') {
    videoId = url.searchParams.get('v');
  } else {
    const pathMatch = url.pathname.match(/^\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{6,20})\/?$/);
    videoId = pathMatch && pathMatch[1];
  }
  if (!/^[A-Za-z0-9_-]{6,20}$/.test(String(videoId || ''))) {
    throw new Error('这不是受支持的 YouTube 视频链接。');
  }
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
}

function normaliseDouyinLaunchUrl(value) {
  const url = new URL(String(value || '').trim());
  if (url.protocol !== 'https:' || !DOUYIN_LAUNCH_HOSTS.has(url.hostname)
    || url.username || url.password || (url.port && url.port !== '443')) {
    throw new Error('只能打开不含凭据的抖音 HTTPS 链接。');
  }
  if (url.hostname !== 'v.douyin.com' && !/^\/video\/[0-9]{8,32}\/?$/.test(url.pathname)) {
    throw new Error('这不是受支持的抖音视频链接。');
  }
  return url.toString();
}

function normaliseBilibiliLaunchUrl(value) {
  const url = new URL(String(value || '').trim());
  if (!['http:', 'https:'].includes(url.protocol) || !BILIBILI_LAUNCH_HOSTS.has(url.hostname)
    || url.username || url.password || (url.port && !['80', '443'].includes(url.port))) {
    throw new Error('只能提交不含凭据的 B 站视频链接。');
  }
  if (!['b23.tv', 'www.b23.tv'].includes(url.hostname)
    && !/^\/video\/(?:BV[0-9A-Za-z]{10}|av[0-9]+)(?:\/|$)/i.test(url.pathname)) {
    throw new Error('这不是受支持的 B 站视频链接。');
  }
  return url.toString();
}

function normaliseDouyinPayload(payload, senderUrl) {
  if (!isDouyinVideoUrl(senderUrl)) throw new Error('只能从抖音视频页面导入。');
  const page = new URL(senderUrl);
  const pageId = page.pathname.match(/^\/video\/([0-9]{8,32})\/?$/)[1];
  const videoId = String(payload && payload.videoId || '').trim();
  if (videoId !== pageId) throw new Error('抖音页面与视频标识不一致。');
  const source = new URL(String(payload && payload.sourceUrl || ''));
  if (!isDouyinVideoUrl(source.href) || source.pathname.replace(/\/$/, '') !== `/video/${videoId}`) {
    throw new Error('抖音原视频地址无效。');
  }
  const audio = new URL(String(payload && payload.audioUrl || ''));
  const audioHost = audio.hostname.toLowerCase();
  if (audio.protocol !== 'https:' || audio.username || audio.password || (audio.port && audio.port !== '443')
    || !(audioHost === 'douyinvod.com' || audioHost.endsWith('.douyinvod.com'))
    || !audio.pathname.toLowerCase().includes('audio')) {
    throw new Error('抖音页面没有提供可信的独立音频轨。');
  }
  const duration = Number(payload && payload.duration);
  if (!Number.isFinite(duration) || duration <= 0 || duration > 14_400) {
    throw new Error('抖音视频时长无效或超过限制。');
  }
  return {
    videoId,
    sourceUrl: `https://www.douyin.com/video/${videoId}`,
    title: String(payload && payload.title || '抖音视频').replace(/\s+/g, ' ').trim().slice(0, 180),
    duration,
    audioUrl: audio.href,
  };
}

function xiaoePlaybackKey(taskId) {
  return `${XIAOE_PLAYBACK_PREFIX}${taskId}`;
}

// 从签名地址里读出它自己声明的过期时刻。腾讯云 key 防盗链把过期 UNIX 秒写成十六进制 `t`,
// 分片与 m3u8 共用同一份签名,所以这一个时刻就是整段画面的寿命。
function xiaoePlaybackExpiry(videoUrl, createdAt) {
  const fallback = createdAt + XIAOE_PLAYBACK_FALLBACK_TTL_MS;
  let declared = 0;
  try {
    const raw = new URL(videoUrl).searchParams.get('t') || '';
    if (/^[0-9a-fA-F]{7,12}$/.test(raw)) declared = parseInt(raw, 16) * 1000;
  } catch (_) { /* 地址已在 normalise 阶段校验,这里只做尽力解析。 */ }
  if (!Number.isFinite(declared) || declared <= createdAt) return fallback;
  return Math.min(declared, createdAt + XIAOE_PLAYBACK_MAX_TTL_MS);
}

async function rememberXiaoePlayback(taskId, payload, workbenchBase) {
  const id = String(taskId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || !payload.videoUrl) return;
  const videoUrl = normaliseXiaoePlaybackUrl(payload.videoUrl);
  const createdAt = Date.now();
  // 存 local 而不是 session:浏览器重启后画面仍在,直到签名自己过期。过期条目由 pruneXiaoePlaybackCache 清走。
  await chrome.storage.local.set({
    [xiaoePlaybackKey(id)]: {
      taskId: id,
      videoId: payload.videoId,
      sourceUrl: payload.sourceUrl,
      videoUrl,
      workbenchBase: normaliseWorkbench(workbenchBase),
      createdAt,
      expiresAt: xiaoePlaybackExpiry(videoUrl, createdAt),
    },
  });
}

// 同一条任务有两个详情页地址:老页面 /tasks/<id> 与重构版 /next/tasks/<id>。
// 两者同源、同一个任务、同一个账号,画面签名对它们是同一件东西。这里只放宽
// 「路径前缀」,任务 id 必须仍然精确匹配 —— 可信发送方的判据没有变松。
function isTaskDetailPath(pathname, taskId) {
  const id = encodeURIComponent(taskId);
  return pathname === `/tasks/${id}` || pathname === `/next/tasks/${id}`;
}

function xiaoePlaybackExpired(entry) {
  const expiresAt = Number(entry && entry.expiresAt || 0)
    || (Number(entry && entry.createdAt || 0) + XIAOE_PLAYBACK_FALLBACK_TTL_MS);
  return !expiresAt || Date.now() >= expiresAt;
}

async function getXiaoePlayback(message, sender) {
  const taskId = String(message.taskId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(taskId) || !sender.tab) {
    return { ok: false, code: 'BAD_TASK' };
  }
  let settings;
  let page;
  try {
    settings = await chrome.storage.local.get({ workbenchBase: DEFAULT_WORKBENCH });
    settings.workbenchBase = normaliseWorkbench(settings.workbenchBase);
    page = new URL(sender.tab.url || '');
  } catch (_) {
    return { ok: false, code: 'UNTRUSTED_SENDER' };
  }
  if (page.origin !== settings.workbenchBase || !isTaskDetailPath(page.pathname, taskId)) {
    return { ok: false, code: 'UNTRUSTED_SENDER' };
  }
  const key = xiaoePlaybackKey(taskId);
  const stored = await chrome.storage.local.get(key);
  const entry = stored[key];
  if (!entry) return { ok: true, found: false };
  if (entry.workbenchBase !== settings.workbenchBase || xiaoePlaybackExpired(entry)) {
    await chrome.storage.local.remove(key).catch(() => {});
    return { ok: true, found: false };
  }
  try {
    return {
      ok: true,
      found: true,
      taskId,
      videoUrl: normaliseXiaoePlaybackUrl(entry.videoUrl),
      expiresAt: Number(entry.expiresAt || 0) || null,
    };
  } catch (_) {
    await chrome.storage.local.remove(key).catch(() => {});
    return { ok: true, found: false };
  }
}

async function clearXiaoePlaybackCache() {
  const stored = await chrome.storage.local.get(null);
  const keys = Object.keys(stored || {}).filter(key => key.startsWith(XIAOE_PLAYBACK_PREFIX));
  if (keys.length) await chrome.storage.local.remove(keys);
}

// local 不会像 session 那样随浏览器重启清空,所以过期签名必须主动扫掉,避免长期堆积在磁盘上。
async function pruneXiaoePlaybackCache() {
  const stored = await chrome.storage.local.get(null);
  const stale = Object.keys(stored || {})
    .filter(key => key.startsWith(XIAOE_PLAYBACK_PREFIX))
    .filter(key => xiaoePlaybackExpired(stored[key]));
  if (stale.length) await chrome.storage.local.remove(stale);
  return stale.length;
}

// ── 画面续签 ────────────────────────────────────────────────────────────────
// 签名过期后画面就没了,但课程页每次打开都会签发新的。续签只重开一次课程页、取回新签名并
// 写入 local,不调用工作台任何接口、不创建任务、不产生后端请求——服务端对这件事完全无感。
// 由用户在详情页点击触发,不做后台轮询。

function xiaoeRefreshKey(tabId) {
  return `${XIAOE_REFRESH_PREFIX}${tabId}`;
}

async function getXiaoeRefresh(tabId) {
  const key = xiaoeRefreshKey(tabId);
  const stored = await chrome.storage.session.get(key);
  return stored[key] || null;
}

async function setXiaoeRefresh(tabId, value) {
  await chrome.storage.session.set({ [xiaoeRefreshKey(tabId)]: value });
}

async function clearXiaoeRefresh(tabId) {
  await chrome.storage.session.remove(xiaoeRefreshKey(tabId));
  if (chrome.alarms) await chrome.alarms.clear(`vt-xiaoe-refresh:${tabId}`);
}

// 续签目标页只接受小鹅通视频页。优先采用扩展自己存过的来源,其次才是详情页给的地址,
// 这样详情页无法把扩展当成"打开任意网页"的跳板。
async function xiaoeRefreshTarget(taskId, requested) {
  const key = xiaoePlaybackKey(taskId);
  const stored = await chrome.storage.local.get(key);
  const remembered = stored[key] && stored[key].sourceUrl;
  for (const candidate of [remembered, requested]) {
    if (!candidate) continue;
    try {
      const url = normaliseXiaoeLaunchUrl(candidate);
      if (isXiaoeVideoUrl(url)) return url;
    } catch (_) { /* 换下一个候选。 */ }
  }
  throw new Error('没有可信的小鹅通课程页地址,请回到原课程页重新导入一次。');
}

async function startXiaoePlaybackRefresh(message, sender) {
  const taskId = String(message.taskId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(taskId) || !sender.tab) {
    return { ok: false, code: 'BAD_TASK', message: '任务标识无效。' };
  }
  let workbenchBase;
  let page;
  try {
    const settings = await chrome.storage.local.get({ workbenchBase: DEFAULT_WORKBENCH });
    workbenchBase = normaliseWorkbench(settings.workbenchBase);
    page = new URL(sender.tab.url || '');
  } catch (_) {
    return { ok: false, code: 'UNTRUSTED_SENDER' };
  }
  // 只有工作台自己的该任务详情页可以为它续签。
  if (page.origin !== workbenchBase || !isTaskDetailPath(page.pathname, taskId)) {
    return { ok: false, code: 'UNTRUSTED_SENDER' };
  }

  let targetUrl;
  try {
    targetUrl = await xiaoeRefreshTarget(taskId, message.sourceUrl);
  } catch (error) {
    return { ok: false, code: 'NO_SOURCE', message: error.message };
  }

  // 静默模式实测可行:课程页在后台标签页里同样会签发新地址。前台模式让用户看得见发生了什么。
  const silent = message.mode === 'background';
  let tab = null;
  try {
    tab = await chrome.tabs.create({ url: targetUrl, active: !silent });
    await setXiaoeRefresh(tab.id, {
      taskId,
      workbenchTabId: sender.tab.id,
      workbenchBase,
      silent,
      createdAt: Date.now(),
    });
    if (chrome.alarms) chrome.alarms.create(`vt-xiaoe-refresh:${tab.id}`, { delayInMinutes: 1 });
    return { ok: true, taskId, silent, message: silent ? '正在后台读取新的画面地址…' : '已打开课程页读取新的画面地址…' };
  } catch (error) {
    if (tab && tab.id) {
      await clearXiaoeRefresh(tab.id).catch(() => {});
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
    return { ok: false, code: 'TAB_OPEN_FAILED', message: error && error.message || '无法打开小鹅通课程页。' };
  }
}

async function reportXiaoeRefresh(pending, result) {
  if (!pending || !pending.workbenchTabId) return;
  try {
    await chrome.tabs.sendMessage(pending.workbenchTabId, {
      type: 'VT_XIAOE_PLAYBACK_REFRESHED',
      taskId: pending.taskId,
      result,
    });
  } catch (_) { /* 详情页可能已关闭或刷新,它自己有超时。 */ }
}

async function completeXiaoePlaybackRefresh(tabId, message) {
  const pending = await getXiaoeRefresh(tabId);
  if (!pending) return null;
  const payload = message && message.payload;
  let result;
  try {
    const videoUrl = normaliseXiaoePlaybackUrl(payload && payload.videoUrl);
    await rememberXiaoePlayback(pending.taskId, { ...payload, videoUrl }, pending.workbenchBase);
    const stored = await chrome.storage.local.get(xiaoePlaybackKey(pending.taskId));
    const entry = stored[xiaoePlaybackKey(pending.taskId)];
    result = { ok: true, taskId: pending.taskId, expiresAt: (entry && entry.expiresAt) || null };
  } catch (error) {
    result = { ok: false, code: 'NO_PLAYBACK', message: error && error.message || '课程页没有提供可播放的画面地址。' };
  }
  await reportXiaoeRefresh(pending, result);
  await clearXiaoeRefresh(tabId).catch(() => {});
  // 续签用的课程页始终由扩展自己收拾干净,前台模式也不把它留给用户。
  try { await chrome.tabs.remove(tabId); } catch (_) { /* 已经关掉了。 */ }
  return result;
}

async function failXiaoePlaybackRefresh(tabId, result) {
  const pending = await getXiaoeRefresh(tabId);
  if (!pending) return;
  await reportXiaoeRefresh(pending, result);
  await clearXiaoeRefresh(tabId).catch(() => {});
}

function normaliseXiaoePayload(payload, senderUrl) {
  if (!isXiaoeVideoUrl(senderUrl)) throw new Error('只能从小鹅通视频页面导入。');
  const page = new URL(senderUrl);
  const pageId = page.pathname.match(/^\/p\/course\/video\/(v_[0-9A-Za-z_-]{6,80})\/?$/)[1];
  const videoId = String(payload && payload.videoId || '').trim();
  if (videoId !== pageId) throw new Error('小鹅通页面与视频标识不一致。');
  const source = new URL(String(payload && payload.sourceUrl || ''));
  if (!isXiaoeVideoUrl(source.href) || source.hostname !== page.hostname
    || source.pathname.replace(/\/$/, '') !== `/p/course/video/${videoId}`) {
    throw new Error('小鹅通原视频地址无效。');
  }
  const audio = new URL(String(payload && payload.audioUrl || ''));
  if (audio.protocol !== 'https:' || audio.username || audio.password || (audio.port && audio.port !== '443')
    || audio.hostname.toLowerCase() !== 'encrypt-k-vod.xet.tech'
    || !audio.pathname.toLowerCase().endsWith('.mp3')) {
    throw new Error('小鹅通页面没有提供可信的独立音频轨。');
  }
  const duration = Number(payload && payload.duration);
  if (!Number.isFinite(duration) || duration <= 0 || duration > 14_400) {
    throw new Error('小鹅通视频时长无效或超过限制。');
  }
  return {
    videoId,
    sourceUrl: source.href,
    title: String(payload && payload.title || '小鹅通课程').replace(/\s+/g, ' ').trim().slice(0, 180),
    duration,
    audioUrl: audio.href,
    videoUrl: normaliseXiaoePlaybackUrl(payload && payload.videoUrl, { optional: true }),
  };
}

function importFailure(response, body) {
  if (response.status === 401) {
    return { ok: false, code: 'TOKEN_INVALID', message: '导入令牌无效或已吊销。请在工作台重新生成后，到扩展设置中更新。' };
  }
  if (response.status === 429) {
    return { ok: false, code: 'QUEUE_FULL', message: '工作台队列已满，请等待现有任务完成后再试。' };
  }
  return {
    ok: false,
    code: 'IMPORT_REJECTED',
    message: (body && body.detail) || `工作台拒绝导入（HTTP ${response.status}）。`,
  };
}

async function credentialsStillMatch(workbenchBase, importToken) {
  try {
    const current = await chrome.storage.local.get({ workbenchBase: DEFAULT_WORKBENCH, importToken: '' });
    return normaliseWorkbench(current.workbenchBase) === workbenchBase
      && String(current.importToken || '').trim() === importToken;
  } catch (_) {
    // A malformed setting written while the request was in flight is also a credential change.
    return false;
  }
}

async function rememberDouyinTask(videoId, taskId, workbenchBase) {
  const stored = await chrome.storage.local.get({ [DOUYIN_TASKS_KEY]: {} });
  const tasks = stored[DOUYIN_TASKS_KEY] && typeof stored[DOUYIN_TASKS_KEY] === 'object'
    ? stored[DOUYIN_TASKS_KEY] : {};
  tasks[videoId] = { taskId, workbenchBase, updatedAt: Date.now() };
  const ordered = Object.entries(tasks).sort((left, right) => right[1].updatedAt - left[1].updatedAt).slice(0, 50);
  await chrome.storage.local.set({ [DOUYIN_TASKS_KEY]: Object.fromEntries(ordered) });
}

async function existingDouyinTask(videoId) {
  const stored = await chrome.storage.local.get({
    workbenchBase: DEFAULT_WORKBENCH,
    importToken: '',
    [DOUYIN_TASKS_KEY]: {},
  });
  const entry = stored[DOUYIN_TASKS_KEY] && stored[DOUYIN_TASKS_KEY][videoId];
  if (!entry) return null;
  try {
    const workbenchBase = normaliseWorkbench(stored.workbenchBase);
    const importToken = String(stored.importToken || '').trim();
    if (workbenchBase !== entry.workbenchBase || !importToken) return null;
    const response = await fetch(`${workbenchBase}/api/tasks/lookup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Import-Token': importToken },
      body: JSON.stringify({ url: `https://www.douyin.com/video/${videoId}`, language: 'auto' }),
    });
    const body = response.ok ? await response.json() : null;
    if (!(await credentialsStillMatch(workbenchBase, importToken))) return null;
    if (!body || !body.found || !body.task || !body.task.id) {
      const tasks = { ...(stored[DOUYIN_TASKS_KEY] || {}) };
      delete tasks[videoId];
      await chrome.storage.local.set({ [DOUYIN_TASKS_KEY]: tasks });
      return null;
    }
    return { taskId: body.task.id, workbenchBase, updatedAt: entry.updatedAt };
  } catch (_) {
    return null;
  }
}

async function importTranscript(message, sender) {
  if (!sender.tab || !isYouTubeWatchUrl(sender.tab.url || '')) {
    return { ok: false, code: 'UNTRUSTED_SENDER', message: '只能从 YouTube 播放页导入字幕。' };
  }
  const payload = message.payload || {};
  if (!Array.isArray(payload.segments) || !payload.segments.length || payload.segments.length > 20000) {
    return { ok: false, code: 'INVALID_SEGMENTS', message: '字幕片段无效或数量超过工作台限制。' };
  }

  let settings;
  try {
    settings = await chrome.storage.local.get({ workbenchBase: DEFAULT_WORKBENCH, importToken: '' });
    settings.workbenchBase = normaliseWorkbench(settings.workbenchBase);
  } catch (error) {
    return { ok: false, code: 'BAD_SETTINGS', message: error.message || '扩展设置中的工作台地址无效。' };
  }
  const requestToken = settings.importToken.trim();
  if (!requestToken) {
    return { ok: false, code: 'TOKEN_MISSING', message: '尚未配置导入令牌。请打开扩展设置，粘贴工作台生成的令牌。' };
  }

  let response;
  let body = null;
  try {
    response = await fetch(`${settings.workbenchBase}/api/tasks/transcript-import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Import-Token': requestToken },
      body: JSON.stringify({
        url: payload.url,
        title: String(payload.title || '').slice(0, 180),
        segments: payload.segments,
        text: '',
        language: payload.language || 'auto',
      }),
    });
    try { body = await response.json(); } catch (_) { /* message below handles an empty response */ }
  } catch (_) {
    return { ok: false, code: 'WORKBENCH_UNREACHABLE', message: '无法连接本地工作台。请确认服务已启动，且扩展设置中的地址正确。' };
  }
  // 设置在请求途中被配对页或选项页替换时，旧账号的成功响应不能交给 content script。
  if (!(await credentialsStillMatch(settings.workbenchBase, requestToken))) {
    return { ok: false, code: 'CREDENTIAL_CHANGED', message: '工作台账号或导入令牌已切换，已丢弃旧导入响应。' };
  }
  if (!response.ok) return importFailure(response, body);
  if (!body || !/^[A-Za-z0-9_-]{1,64}$/.test(String(body.id || ''))) {
    return { ok: false, code: 'EMPTY_RESPONSE', message: '工作台没有返回有效任务编号，请重试。' };
  }
  return {
    ok: true,
    taskId: body.id,
    taskStatus: body.status || 'pending',
    segments: body.segments,
    duplicate: Boolean(body.duplicate),
    workbenchBase: settings.workbenchBase,
    message: body.message || `已导入 ${body.segments} 句字幕，工作台正在生成笔记。`,
  };
}

async function importDouyinAudio(message, sender) {
  if (!sender.tab || !isDouyinVideoUrl(sender.tab.url || '')) {
    return { ok: false, code: 'UNTRUSTED_SENDER', message: '只能从抖音视频页面导入。' };
  }
  let payload;
  try {
    payload = normaliseDouyinPayload(message.payload || {}, sender.tab.url || '');
  } catch (error) {
    return { ok: false, code: 'INVALID_DOUYIN_MEDIA', message: error.message || '抖音音频轨无效。' };
  }
  let settings;
  try {
    settings = await chrome.storage.local.get({ workbenchBase: DEFAULT_WORKBENCH, importToken: '' });
    settings.workbenchBase = normaliseWorkbench(settings.workbenchBase);
  } catch (error) {
    return { ok: false, code: 'BAD_SETTINGS', message: error.message || '扩展设置中的工作台地址无效。' };
  }
  const requestToken = String(settings.importToken || '').trim();
  if (!requestToken) {
    return { ok: false, code: 'TOKEN_MISSING', message: '尚未连接工作台。请回到首页的「粘贴字幕」页签，一键连接扩展。' };
  }
  let response;
  let body = null;
  try {
    response = await fetch(`${settings.workbenchBase}/api/tasks/douyin-audio-import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Import-Token': requestToken },
      body: JSON.stringify({
        source_url: payload.sourceUrl,
        video_id: payload.videoId,
        title: payload.title,
        duration: payload.duration,
        audio_url: payload.audioUrl,
        language: 'auto',
      }),
    });
    try { body = await response.json(); } catch (_) { /* Empty errors use the status fallback. */ }
  } catch (_) {
    return { ok: false, code: 'WORKBENCH_UNREACHABLE', message: '无法连接本地工作台。请确认服务已启动。' };
  }
  if (!(await credentialsStillMatch(settings.workbenchBase, requestToken))) {
    return { ok: false, code: 'CREDENTIAL_CHANGED', message: '工作台账号或导入令牌已切换，已丢弃旧导入响应。' };
  }
  if (!response.ok) return importFailure(response, body);
  try { await rememberDouyinTask(payload.videoId, body.id, settings.workbenchBase); } catch (_) { /* Optional panel restore cache. */ }
  return {
    ok: true,
    taskId: body.id,
    taskStatus: body.status || 'pending',
    duplicate: Boolean(body.duplicate),
    workbenchBase: settings.workbenchBase,
    message: body.message || '抖音独立音频轨已导入，工作台正在完整转录。',
  };
}

async function importXiaoeAudio(message, sender) {
  if (!sender.tab || !isXiaoeVideoUrl(sender.tab.url || '')) {
    return { ok: false, code: 'UNTRUSTED_SENDER', message: '只能从小鹅通视频页面导入。' };
  }
  let payload;
  try {
    payload = normaliseXiaoePayload(message.payload || {}, sender.tab.url || '');
  } catch (error) {
    return { ok: false, code: 'INVALID_XIAOE_MEDIA', message: error.message || '小鹅通音频轨无效。' };
  }
  let settings;
  try {
    settings = await chrome.storage.local.get({ workbenchBase: DEFAULT_WORKBENCH, importToken: '' });
    settings.workbenchBase = normaliseWorkbench(settings.workbenchBase);
  } catch (error) {
    return { ok: false, code: 'BAD_SETTINGS', message: error.message || '扩展设置中的工作台地址无效。' };
  }
  const requestToken = String(settings.importToken || '').trim();
  if (!requestToken) {
    return { ok: false, code: 'TOKEN_MISSING', message: '尚未连接工作台。请回到首页一键连接扩展。' };
  }
  let response;
  let body = null;
  try {
    response = await fetch(`${settings.workbenchBase}/api/tasks/xiaoe-audio-import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Import-Token': requestToken },
      body: JSON.stringify({
        source_url: payload.sourceUrl,
        video_id: payload.videoId,
        title: payload.title,
        duration: payload.duration,
        audio_url: payload.audioUrl,
        language: 'auto',
      }),
    });
    try { body = await response.json(); } catch (_) { /* Empty errors use the status fallback. */ }
  } catch (_) {
    return { ok: false, code: 'WORKBENCH_UNREACHABLE', message: '无法连接本地工作台。请确认服务已启动。' };
  }
  if (!(await credentialsStillMatch(settings.workbenchBase, requestToken))) {
    return { ok: false, code: 'CREDENTIAL_CHANGED', message: '工作台账号或导入令牌已切换，已丢弃旧导入响应。' };
  }
  if (!response.ok) return importFailure(response, body);
  if (!body || !/^[A-Za-z0-9_-]{1,64}$/.test(String(body.id || ''))) {
    return { ok: false, code: 'EMPTY_RESPONSE', message: '工作台没有返回有效任务编号，请重试。' };
  }
  try {
    await rememberXiaoePlayback(body.id, payload, settings.workbenchBase);
  } catch (_) { /* Playback is optional; MP3 transcription remains usable if session storage fails. */ }
  return {
    ok: true,
    taskId: body.id,
    taskStatus: body.status || 'pending',
    duplicate: Boolean(body.duplicate),
    workbenchBase: settings.workbenchBase,
    message: body.message || '小鹅通独立音频轨已导入，工作台正在完整转录。',
  };
}

const delay = (milliseconds) => new Promise(resolve => setTimeout(resolve, milliseconds));

function isPopupSender(sender) {
  return Boolean(sender && sender.id === chrome.runtime.id && sender.url
    && chrome.runtime.getURL && sender.url === chrome.runtime.getURL('popup.html'));
}

function launchContext(settings, sender) {
  if (isPopupSender(sender)) return { launchSource: 'popup', workbenchTabId: null };
  if (!sender.tab || !sender.tab.id) throw new Error('只能从已连接的工作台或扩展弹窗发起导入。');
  if (new URL(sender.tab.url || '').origin !== settings.workbenchBase) {
    throw new Error('当前页面不是已连接的工作台。');
  }
  return { launchSource: 'workbench', workbenchTabId: sender.tab.id };
}

async function getPopupImportState() {
  const stored = await chrome.storage.session.get(POPUP_IMPORT_KEY);
  return stored[POPUP_IMPORT_KEY] || null;
}

function platformDisplayName(platform) {
  return platform === 'douyin' ? '抖音' : platform === 'bilibili' ? 'B 站'
    : platform === 'xiaoe' ? '小鹅通' : 'YouTube';
}

async function setPopupBadge(state, taskStatus = '') {
  if (!chrome.action || !chrome.action.setBadgeText) return;
  const taskActive = state === 'success' && ['pending', 'processing'].includes(taskStatus);
  const badge = ['waiting', 'importing'].includes(state) || taskActive ? '…'
    : state === 'attention' || state === 'error' ? '!'
      : state === 'success' ? '✓' : '';
  const color = state === 'success' && !taskActive ? '#247658'
    : state === 'attention' || state === 'error' ? '#b33a3a' : '#c95568';
  try {
    await chrome.action.setBadgeText({ text: badge });
    if (badge && chrome.action.setBadgeBackgroundColor) {
      await chrome.action.setBadgeBackgroundColor({ color });
    }
  } catch (_) { /* Badge feedback is optional; import state remains authoritative. */ }
}

async function setPopupImportState(value) {
  const platform = ['youtube', 'bilibili', 'douyin', 'xiaoe'].includes(value.platform) ? value.platform : 'youtube';
  const state = {
    jobId: String(value.jobId || ''),
    platform,
    state: String(value.state || 'waiting'),
    message: String(value.message || '').slice(0, 300),
    taskId: String(value.taskId || ''),
    taskStatus: ['pending', 'processing', 'success', 'failed'].includes(value.taskStatus) ? value.taskStatus : '',
    sourceUrl: String(value.sourceUrl || '').slice(0, 2048),
    workbenchBase: value.workbenchBase ? normaliseWorkbench(value.workbenchBase) : '',
    taskProgress: Math.max(0, Math.min(99, Number(value.taskProgress) || 0)),
    updatedAt: Date.now(),
  };
  await chrome.storage.session.set({ [POPUP_IMPORT_KEY]: state });
  await setPopupBadge(state.state, state.taskStatus);
  return state;
}

async function preparePopupImport(platform, jobId, workbenchBase, sourceUrl) {
  const current = await getPopupImportState();
  const taskActive = current && current.state === 'success' && ['pending', 'processing'].includes(current.taskStatus);
  if (current && (taskActive || ['waiting', 'importing', 'attention'].includes(current.state))) {
    throw new Error(`已有一个 ${platformDisplayName(current.platform)} 任务仍在处理，请完成后再提交下一个。`);
  }
  const waitingMessage = platform === 'xiaoe' ? '正在读取小鹅通独立音频轨…' : platform === 'douyin'
    ? '正在后台读取抖音独立音频轨…'
    : platform === 'bilibili' ? '正在向工作台提交 B 站公开链接…' : '正在后台读取 YouTube 已有字幕…';
  return setPopupImportState({
    platform,
    jobId,
    state: 'waiting',
    workbenchBase,
    sourceUrl,
    message: waitingMessage,
  });
}

async function publishPlatformResult(platform, pending, result) {
  if (pending.launchSource === 'popup') {
    await setPopupImportState({
      platform,
      jobId: pending.jobId,
      state: result && result.ok ? 'success' : 'error',
      message: result && result.message || `${platformDisplayName(platform)}导入失败。`,
      taskId: result && result.taskId,
      taskStatus: result && result.taskStatus,
      sourceUrl: pending.sourceUrl,
      workbenchBase: result && result.workbenchBase || pending.workbenchBase,
    });
    return;
  }
  await chrome.tabs.sendMessage(pending.workbenchTabId, {
    type: `VT_${platform.toUpperCase()}_RESULT`,
    jobId: pending.jobId,
    result,
  });
}

async function publishPlatformAttention(platform, pending, message) {
  if (pending.launchSource === 'popup') {
    await setPopupImportState({
      platform,
      jobId: pending.jobId,
      state: 'attention',
      message,
      workbenchBase: pending.workbenchBase,
      sourceUrl: pending.sourceUrl,
    });
    return;
  }
  await chrome.tabs.sendMessage(pending.workbenchTabId, {
    type: `VT_${platform.toUpperCase()}_ATTENTION`,
    jobId: pending.jobId,
    message,
  });
}

function youtubePendingKey(tabId) {
  return `${YOUTUBE_PENDING_PREFIX}${tabId}`;
}

async function getYouTubePending(tabId) {
  const key = youtubePendingKey(tabId);
  const stored = await chrome.storage.session.get(key);
  return stored[key] || null;
}

async function setYouTubePending(tabId, value) {
  await chrome.storage.session.set({ [youtubePendingKey(tabId)]: value });
}

async function clearYouTubePending(tabId) {
  await chrome.storage.session.remove(youtubePendingKey(tabId));
  if (chrome.alarms) await chrome.alarms.clear(`vt-youtube-timeout:${tabId}`);
}

async function deliverYouTubeResult(tabId, result) {
  const pending = await getYouTubePending(tabId);
  if (!pending) return;
  try {
    await publishPlatformResult('youtube', pending, result);
  } catch (_) { /* The workbench page has its own timeout if it was closed or reloaded. */ }
  await clearYouTubePending(tabId).catch(() => {});
  try { await chrome.tabs.remove(tabId); } catch (_) { /* Already closed. */ }
}

async function requestYouTubeAttention(tabId, message) {
  const pending = await getYouTubePending(tabId);
  if (!pending || pending.state === 'importing') return false;
  await setYouTubePending(tabId, { ...pending, state: 'attention' });
  if (chrome.alarms) {
    await chrome.alarms.clear(`vt-youtube-timeout:${tabId}`);
    chrome.alarms.create(`vt-youtube-timeout:${tabId}`, { delayInMinutes: 5 });
  }
  try { await chrome.tabs.update(tabId, { active: true }); } catch (_) { /* Keep waiting in place. */ }
  try {
    await publishPlatformAttention('youtube', pending, message);
  } catch (_) { /* Workbench may have been closed. */ }
  return true;
}

const youtubeExtractionLocks = new Set();

async function maybeStartYouTubeExtraction(tabId) {
  if (youtubeExtractionLocks.has(tabId)) return;
  const initial = await getYouTubePending(tabId);
  if (!initial || initial.state === 'importing') return;
  youtubeExtractionLocks.add(tabId);
  try {
    let ready = false;
    let tabUrl = '';
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const pending = await getYouTubePending(tabId);
      if (!pending || pending.state === 'importing') return;
      let tab;
      try { tab = await chrome.tabs.get(tabId); } catch (_) { return; }
      tabUrl = String(tab && tab.url || '');
      if (isYouTubeWatchUrl(tabUrl)) {
        try {
          const state = await chrome.tabs.sendMessage(tabId, { type: 'VT_GET_PAGE_STATE' });
          if (state && state.ok && state.isWatchPage) { ready = true; break; }
        } catch (_) { /* document_idle content script is not ready yet */ }
      }
      await delay(250);
    }
    if (!ready) {
      await requestYouTubeAttention(tabId, isYouTubeWatchUrl(tabUrl)
        ? 'YouTube 页面仍在加载，请刷新页面。页面准备好后会自动继续。'
        : 'YouTube 要求确认访问。完成页面提示后会自动继续。');
      return;
    }
    const pending = await getYouTubePending(tabId);
    if (!pending) return;
    await setYouTubePending(tabId, { ...pending, state: 'importing' });
    let result;
    try {
      result = await chrome.tabs.sendMessage(tabId, { type: 'VT_EXTRACT' });
    } catch (_) {
      result = { ok: false, code: 'YOUTUBE_PAGE_UNAVAILABLE', message: 'YouTube 页面连接中断，请重新提交链接。' };
    }
    await deliverYouTubeResult(tabId, result || {
      ok: false, code: 'YOUTUBE_EMPTY_RESULT', message: 'YouTube 页面没有返回字幕结果，请重新提交链接。',
    });
  } finally {
    youtubeExtractionLocks.delete(tabId);
  }
}

// Serialized into MAIN: no extension globals or credentials enter the page.
async function fetchBilibiliPageData(step, expected, params) {
  try {
    const page = new URL(location.href);
    const match = page.pathname.match(/^\/video\/(BV[0-9A-Za-z]{10})\/?$/);
    if (page.protocol !== 'https:' || !['www.bilibili.com', 'm.bilibili.com', 'bilibili.com'].includes(page.hostname)
      || !match || match[1] !== expected.bvid || Number(page.searchParams.get('p') || '1') !== expected.p) return null;
    async function read(url, api = true) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      try {
        // API calls need the viewer's login. The signed subtitle file does not (verified in a
        // logged-in browser without cookies), and sending cookies to the CDN can break CORS.
        const response = await fetch(url, api
          ? { credentials: 'include', signal: controller.signal, redirect: 'error' }
          : { credentials: 'omit', signal: controller.signal });
        if (!response.ok) return null;
        const text = await response.text();
        if (text.length > 8_000_000) return null;
        const json = JSON.parse(text);
        return api ? (json && json.code === 0 ? json.data : null) : json;
      } finally { clearTimeout(timer); }
    }
    if (step === 'view') return await read(`https://api.bilibili.com/x/web-interface/view?bvid=${match[1]}`);
    if (step === 'player') {
      const query = `aid=${params.aid}&cid=${params.cid}`;
      let result;
      try { result = await read(`https://api.bilibili.com/x/player/wbi/v2?${query}`); } catch (_) { /* Try the older endpoint. */ }
      return result || await read(`https://api.bilibili.com/x/player/v2?${query}`);
    }
    if (step === 'subtitle') return await read(params.url, false);
  } catch (_) { /* Never return errors containing signed subtitle addresses. */ }
  return null;
}

async function readBilibiliSubtitles(tabId, targetUrl) {
  const logic = globalThis.vtBilibiliSubtitles;
  const expected = logic.videoIdentity(targetUrl);
  if (!expected || !Number.isSafeInteger(tabId) || tabId <= 0) return null;
  const deadline = Date.now() + 15000;
  async function request(step, params = {}) {
    // Recheck on every step: a tab may navigate while a request is in flight.
    const tab = await chrome.tabs.get(tabId);
    const current = logic.videoIdentity(tab && tab.url);
    if (!current || current.url !== expected.url) return null;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    let timer;
    try {
      const results = await Promise.race([
        chrome.scripting.executeScript({
          target: { tabId }, world: 'MAIN', func: fetchBilibiliPageData,
          args: [step, { bvid: expected.bvid, p: expected.p }, params],
        }),
        new Promise(resolve => { timer = setTimeout(() => resolve([]), remaining); }),
      ]);
      return Array.isArray(results) && results.length === 1 ? results[0].result : null;
    } finally { clearTimeout(timer); }
  }
  const view = await request('view');
  if (!view || !Number.isSafeInteger(view.aid) || view.aid <= 0
    || typeof view.title !== 'string' || view.title.length > 500) return null;
  const cid = logic.resolveCid(view.pages, expected.p);
  if (!cid) return null;
  const player = await request('player', { aid: view.aid, cid });
  const subtitles = player && player.subtitle && player.subtitle.subtitles;
  if (!Array.isArray(subtitles) || subtitles.length > 100) return null;
  const remaining = subtitles.slice();
  let track;
  while ((track = logic.chooseTrack(remaining))) {
    remaining.splice(remaining.indexOf(track), 1);
    const data = await request('subtitle', { url: logic.subtitleUrl(track.subtitle_url) });
    if (!data) return null;
    const segments = logic.toSegments(data.body);
    if (segments.length) return {
      url: expected.url, title: view.title.trim().slice(0, 180), segments,
      language: 'auto', subtitle_origin: logic.subtitleOrigin(track),
    };
  }
  return null;
}

async function tryBilibiliTranscript(message, targetUrl, settings, requestToken) {
  try {
    const payload = await readBilibiliSubtitles(message.tabId, targetUrl);
    if (!payload || !(await credentialsStillMatch(settings.workbenchBase, requestToken))) return null;
    const response = await fetch(`${settings.workbenchBase}/api/tasks/transcript-import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Import-Token': requestToken },
      body: JSON.stringify(payload),
    });
    if (!response.ok) return null;
    const body = await response.json();
    if (!body || typeof body.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(body.id)) return null;
    if (!(await credentialsStillMatch(settings.workbenchBase, requestToken))) return null;
    return {
      ok: true, taskId: body.id, taskStatus: body.status || 'pending',
      duplicate: Boolean(body.duplicate), workbenchBase: settings.workbenchBase,
      message: `已读取 B 站字幕（${payload.segments.length} 句），工作台正在整理`,
    };
  } catch (_) { return null; }
}

async function startBilibiliImport(message, sender) {
  let settings;
  let targetUrl;
  let context;
  try {
    settings = await chrome.storage.local.get({ workbenchBase: DEFAULT_WORKBENCH, importToken: '' });
    settings.workbenchBase = normaliseWorkbench(settings.workbenchBase);
    context = launchContext(settings, sender);
    targetUrl = normaliseBilibiliLaunchUrl(message.url);
  } catch (error) {
    return { ok: false, code: 'INVALID_START', message: error.message || '无法发起 B 站转录。' };
  }
  const requestToken = String(settings.importToken || '').trim();
  if (!requestToken) {
    return { ok: false, code: 'TOKEN_MISSING', message: '请先在「粘贴字幕」页签中一键连接扩展。' };
  }
  const jobId = String(message.jobId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(jobId)) {
    return { ok: false, code: 'BAD_JOB', message: 'B 站导入请求无效，请重试。' };
  }

  let popupPrepared = false;
  if (context.launchSource === 'popup') {
    try {
      await preparePopupImport('bilibili', jobId, settings.workbenchBase, targetUrl);
      popupPrepared = true;
    } catch (error) {
      return { ok: false, code: 'IMPORT_BUSY', message: error.message || '已有视频正在读取。' };
    }
  }

  let response;
  let body = null;
  let result;
  if (context.launchSource === 'popup' && message.entry === 'current') {
    result = await tryBilibiliTranscript(message, targetUrl, settings, requestToken);
  }
  if (!result && !(await credentialsStillMatch(settings.workbenchBase, requestToken))) {
    result = { ok: false, code: 'CREDENTIAL_CHANGED', message: '工作台账号或导入令牌已切换，请重新提交。' };
  }
  if (!result) {
    try {
      response = await fetch(`${settings.workbenchBase}/api/tasks/url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Import-Token': requestToken },
        body: JSON.stringify({ url: targetUrl, language: 'auto' }),
      });
      try { body = await response.json(); } catch (_) { /* Empty errors use the status fallback. */ }
      if (!(await credentialsStillMatch(settings.workbenchBase, requestToken))) {
        result = { ok: false, code: 'CREDENTIAL_CHANGED', message: '工作台账号或导入令牌已切换，已丢弃旧导入响应。' };
      } else if (!response.ok) {
        result = importFailure(response, body);
      } else if (!body || !body.id) {
        result = { ok: false, code: 'EMPTY_RESPONSE', message: '工作台没有返回任务编号，请重试。' };
      } else {
        result = {
          ok: true,
          taskId: body.id,
          taskStatus: body.status || 'pending',
          duplicate: Boolean(body.duplicate),
          workbenchBase: settings.workbenchBase,
          message: body.message || 'B 站任务已创建，工作台正在解析字幕或音频。',
        };
      }
    } catch (_) {
      result = { ok: false, code: 'WORKBENCH_UNREACHABLE', message: '无法连接本地工作台。请确认服务已启动。' };
    }
  }

  if (popupPrepared) {
    await publishPlatformResult('bilibili', {
      jobId,
      launchSource: 'popup',
      workbenchBase: settings.workbenchBase,
      sourceUrl: targetUrl,
    }, result).catch(() => {});
  }
  return result && result.ok ? { ...result, jobId } : result;
}

async function lookupPlatformTask(message, sender) {
  if (!isPopupSender(sender)) {
    return { ok: false, code: 'UNTRUSTED_SENDER', message: '只能从扩展弹窗查询当前视频。' };
  }
  let settings;
  let targetUrl;
  try {
    settings = await chrome.storage.local.get({ workbenchBase: DEFAULT_WORKBENCH, importToken: '' });
    settings.workbenchBase = normaliseWorkbench(settings.workbenchBase);
    const platform = String(message.platform || '');
    targetUrl = platform === 'youtube' ? normaliseYouTubeLaunchUrl(message.url)
      : platform === 'bilibili' ? normaliseBilibiliLaunchUrl(message.url)
        : platform === 'douyin' ? normaliseDouyinLaunchUrl(message.url)
          : platform === 'xiaoe' ? normaliseXiaoeLaunchUrl(message.url) : '';
    if (!targetUrl) throw new Error('当前页面不是受支持的视频。');
  } catch (error) {
    return { ok: false, code: 'INVALID_LOOKUP', message: error.message || '无法识别当前视频。' };
  }
  const requestToken = String(settings.importToken || '').trim();
  if (!requestToken) return { ok: true, found: false, configured: false };
  let response;
  let body = null;
  try {
    response = await fetch(`${settings.workbenchBase}/api/tasks/lookup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Import-Token': requestToken },
      body: JSON.stringify({ url: targetUrl, language: 'auto' }),
    });
    try { body = await response.json(); } catch (_) { /* Status fallback below. */ }
  } catch (_) {
    return { ok: false, code: 'WORKBENCH_UNREACHABLE', message: '无法连接本地工作台。请确认服务已启动。' };
  }
  if (!(await credentialsStillMatch(settings.workbenchBase, requestToken))) {
    return { ok: false, code: 'CREDENTIAL_CHANGED', message: '工作台连接已切换，请重新打开扩展。' };
  }
  if (!response.ok) return importFailure(response, body);
  return {
    ok: true,
    configured: true,
    found: Boolean(body && body.found && body.task && body.task.id),
    task: body && body.task || null,
    workbenchBase: settings.workbenchBase,
    sourceUrl: targetUrl,
  };
}

async function getPlatformTaskStatus(message, sender) {
  if (!isPopupSender(sender)) {
    return { ok: false, code: 'UNTRUSTED_SENDER', message: '只能从扩展弹窗读取任务进度。' };
  }
  const taskId = String(message.taskId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(taskId)) {
    return { ok: false, code: 'BAD_TASK', message: '任务标识无效。' };
  }
  let settings;
  try {
    settings = await chrome.storage.local.get({ workbenchBase: DEFAULT_WORKBENCH, importToken: '' });
    settings.workbenchBase = normaliseWorkbench(settings.workbenchBase);
  } catch (error) {
    return { ok: false, code: 'BAD_SETTINGS', message: error.message || '扩展设置无效。' };
  }
  const requestToken = String(settings.importToken || '').trim();
  if (!requestToken) return { ok: false, code: 'TOKEN_MISSING', message: '尚未连接工作台。' };
  let response;
  let body = null;
  try {
    response = await fetch(`${settings.workbenchBase}/api/tasks/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Import-Token': requestToken },
      body: JSON.stringify({ task_id: taskId }),
    });
    try { body = await response.json(); } catch (_) { /* Status handling below. */ }
  } catch (_) {
    return { ok: false, code: 'WORKBENCH_UNREACHABLE', message: '工作台连接中断。' };
  }
  if (!(await credentialsStillMatch(settings.workbenchBase, requestToken))) {
    return { ok: false, code: 'CREDENTIAL_CHANGED', message: '工作台连接已切换，请重新打开扩展。' };
  }
  if (response.status === 404) return { ok: false, code: 'TASK_NOT_FOUND', message: '任务已不存在，可以重新转录。' };
  if (!response.ok || !body || !body.task) return importFailure(response, body);
  const task = body.task;
  const current = await getPopupImportState();
  if (current && current.taskId === task.id) {
    const failed = task.status === 'failed';
    await setPopupImportState({
      ...current,
      state: failed ? 'error' : current.state,
      taskStatus: task.status,
      message: task.status === 'success'
        ? '转录、章节和 AI 笔记已经完成，可以查看任务。'
        : failed ? '任务处理失败，可以重新发起。' : task.stage || '工作台正在处理任务。',
    });
  }
  return { ok: true, task, workbenchBase: settings.workbenchBase };
}

async function startYouTubeImport(message, sender) {
  let settings;
  let targetUrl;
  let context;
  try {
    settings = await chrome.storage.local.get({ workbenchBase: DEFAULT_WORKBENCH, importToken: '' });
    settings.workbenchBase = normaliseWorkbench(settings.workbenchBase);
    context = launchContext(settings, sender);
    targetUrl = normaliseYouTubeLaunchUrl(message.url);
  } catch (error) {
    return { ok: false, code: 'INVALID_START', message: error.message || '无法发起 YouTube 导入。' };
  }
  if (!String(settings.importToken || '').trim()) {
    return { ok: false, code: 'TOKEN_MISSING', message: '请先在「粘贴字幕」页签中一键连接扩展。' };
  }
  const jobId = String(message.jobId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(jobId)) {
    return { ok: false, code: 'BAD_JOB', message: 'YouTube 导入请求无效，请重试。' };
  }
  let tab = null;
  let popupPrepared = false;
  try {
    if (context.launchSource === 'popup') {
      await preparePopupImport('youtube', jobId, settings.workbenchBase, targetUrl);
      popupPrepared = true;
    }
    tab = await chrome.tabs.create({ url: 'about:blank', active: false });
    await setYouTubePending(tab.id, {
      jobId,
      workbenchTabId: context.workbenchTabId,
      launchSource: context.launchSource,
      workbenchBase: settings.workbenchBase,
      sourceUrl: targetUrl,
      createdAt: Date.now(),
      state: 'waiting',
    });
    if (chrome.alarms) chrome.alarms.create(`vt-youtube-timeout:${tab.id}`, { delayInMinutes: 1 });
    await chrome.tabs.update(tab.id, { url: targetUrl });
    return { ok: true, jobId };
  } catch (error) {
    if (tab && tab.id) {
      await clearYouTubePending(tab.id).catch(() => {});
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
    const message_ = error && error.message || '无法在后台打开 YouTube 链接，请检查扩展权限后重试。';
    if (popupPrepared) {
      await setPopupImportState({
        platform: 'youtube', jobId, state: 'error', workbenchBase: settings.workbenchBase,
        sourceUrl: targetUrl, message: message_,
      }).catch(() => {});
    }
    return { ok: false, code: 'TAB_OPEN_FAILED', message: message_ };
  }
}

function douyinPendingKey(tabId) {
  return `${DOUYIN_PENDING_PREFIX}${tabId}`;
}

async function getDouyinPending(tabId) {
  const key = douyinPendingKey(tabId);
  const stored = await chrome.storage.session.get(key);
  return stored[key] || null;
}

async function setDouyinPending(tabId, value) {
  await chrome.storage.session.set({ [douyinPendingKey(tabId)]: value });
}

async function clearDouyinPending(tabId) {
  await chrome.storage.session.remove(douyinPendingKey(tabId));
  if (chrome.alarms) await chrome.alarms.clear(`vt-douyin-timeout:${tabId}`);
}

async function deliverDouyinResult(tabId, result) {
  const pending = await getDouyinPending(tabId);
  if (!pending) return;
  try {
    await publishPlatformResult('douyin', pending, result);
  } catch (_) { /* The workbench page has its own timeout if it was closed or reloaded. */ }
  await clearDouyinPending(tabId).catch(() => {});
  try { await chrome.tabs.remove(tabId); } catch (_) { /* Already closed. */ }
}

async function startDouyinImport(message, sender) {
  let settings;
  let targetUrl;
  let context;
  try {
    settings = await chrome.storage.local.get({ workbenchBase: DEFAULT_WORKBENCH, importToken: '' });
    settings.workbenchBase = normaliseWorkbench(settings.workbenchBase);
    context = launchContext(settings, sender);
    targetUrl = normaliseDouyinLaunchUrl(message.url);
  } catch (error) {
    return { ok: false, code: 'INVALID_START', message: error.message || '无法发起抖音转录。' };
  }
  if (!String(settings.importToken || '').trim()) {
    return { ok: false, code: 'TOKEN_MISSING', message: '请先在「粘贴字幕」页签中一键连接扩展。' };
  }
  const jobId = String(message.jobId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(jobId)) {
    return { ok: false, code: 'BAD_JOB', message: '抖音导入请求无效，请重试。' };
  }
  let tab = null;
  let popupPrepared = false;
  try {
    if (context.launchSource === 'popup') {
      await preparePopupImport('douyin', jobId, settings.workbenchBase, targetUrl);
      popupPrepared = true;
    }
    tab = await chrome.tabs.create({ url: 'about:blank', active: false });
    await setDouyinPending(tab.id, {
      jobId,
      workbenchTabId: context.workbenchTabId,
      launchSource: context.launchSource,
      workbenchBase: settings.workbenchBase,
      sourceUrl: targetUrl,
      createdAt: Date.now(),
      state: 'waiting',
    });
    if (chrome.alarms) chrome.alarms.create(`vt-douyin-timeout:${tab.id}`, { delayInMinutes: 1 });
    await chrome.tabs.update(tab.id, { url: targetUrl });
    return { ok: true, jobId };
  } catch (error) {
    if (tab && tab.id) {
      await clearDouyinPending(tab.id).catch(() => {});
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
    const message_ = error && error.message || '无法在后台打开抖音链接，请检查扩展权限后重试。';
    if (popupPrepared) {
      await setPopupImportState({
        platform: 'douyin', jobId, state: 'error', workbenchBase: settings.workbenchBase,
        sourceUrl: targetUrl, message: message_,
      }).catch(() => {});
    }
    return { ok: false, code: 'TAB_OPEN_FAILED', message: message_ };
  }
}

async function importCapturedDouyin(message, sender) {
  const tabId = sender.tab && sender.tab.id;
  if (!tabId) return { ok: false, code: 'UNTRUSTED_SENDER' };
  const pending = await getDouyinPending(tabId);
  if (!pending) {
    try {
      const payload = normaliseDouyinPayload(message.payload || {}, sender.tab.url || '');
      const existing = await existingDouyinTask(payload.videoId);
      if (existing) {
        return {
          ok: true, taskId: existing.taskId, workbenchBase: existing.workbenchBase,
          existing: true, message: '已恢复这个抖音视频的转录面板。',
        };
      }
    } catch (_) { /* Treat invalid page metadata as an untrusted capture. */ }
    return { ok: false, code: 'NO_PENDING_IMPORT' };
  }
  if (pending.state === 'importing') return { ok: false, code: 'IMPORT_IN_PROGRESS' };
  await setDouyinPending(tabId, { ...pending, state: 'importing' });
  const result = await importDouyinAudio(message, sender);
  await deliverDouyinResult(tabId, result);
  return result;
}

async function requestDouyinAttention(sender) {
  const tabId = sender.tab && sender.tab.id;
  if (!tabId) return { ok: false };
  const pending = await getDouyinPending(tabId);
  if (!pending || pending.state === 'importing') return { ok: false };
  await setDouyinPending(tabId, { ...pending, state: 'attention' });
  if (chrome.alarms) {
    await chrome.alarms.clear(`vt-douyin-timeout:${tabId}`);
    chrome.alarms.create(`vt-douyin-timeout:${tabId}`, { delayInMinutes: 5 });
  }
  try { await chrome.tabs.update(tabId, { active: true }); } catch (_) { /* Keep waiting in place. */ }
  try {
    await publishPlatformAttention(
      'douyin', pending, '抖音要求完成安全验证。完成页面提示后会自动继续导入。',
    );
  } catch (_) { /* Workbench may have been closed. */ }
  return { ok: true };
}

function xiaoePendingKey(tabId) {
  return `${XIAOE_PENDING_PREFIX}${tabId}`;
}

async function getXiaoePending(tabId) {
  const key = xiaoePendingKey(tabId);
  const stored = await chrome.storage.session.get(key);
  return stored[key] || null;
}

async function setXiaoePending(tabId, value) {
  await chrome.storage.session.set({ [xiaoePendingKey(tabId)]: value });
}

async function clearXiaoePending(tabId) {
  await chrome.storage.session.remove(xiaoePendingKey(tabId));
  if (chrome.alarms) await chrome.alarms.clear(`vt-xiaoe-timeout:${tabId}`);
}

async function deliverXiaoeResult(tabId, result) {
  const pending = await getXiaoePending(tabId);
  if (!pending) return;
  try {
    await publishPlatformResult('xiaoe', pending, result);
  } catch (_) { /* The workbench page has its own timeout if it was closed or reloaded. */ }
  await clearXiaoePending(tabId).catch(() => {});
  if (pending.launchSource === 'popup') {
    if (!result || !result.ok) return;
    const taskId = String(result.taskId || '').trim();
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(taskId)) return;
    let taskUrl = '';
    try {
      const base = normaliseWorkbench(result.workbenchBase || pending.workbenchBase);
      taskUrl = `${base}/tasks/${encodeURIComponent(taskId)}`;
    } catch (_) { return; }
    try {
      await chrome.tabs.update(tabId, { url: taskUrl });
    } catch (_) {
      try {
        await chrome.tabs.create({ url: taskUrl, active: true });
        await chrome.tabs.remove(tabId).catch(() => {});
      } catch (_) { /* Leave the source page available for a manual retry. */ }
    }
    return;
  }
  try { await chrome.tabs.remove(tabId); } catch (_) { /* Already closed. */ }
}

async function startXiaoeLink(message, sender) {
  let settings;
  let targetUrl;
  let context;
  try {
    settings = await chrome.storage.local.get({ workbenchBase: DEFAULT_WORKBENCH, importToken: '' });
    settings.workbenchBase = normaliseWorkbench(settings.workbenchBase);
    context = launchContext(settings, sender);
    targetUrl = normaliseXiaoeLaunchUrl(message.url);
  } catch (error) {
    return { ok: false, code: 'INVALID_START', message: error.message || '无法发起小鹅通导入。' };
  }
  if (!String(settings.importToken || '').trim()) {
    return { ok: false, code: 'TOKEN_MISSING', message: '请先在工作台一键连接扩展。' };
  }
  const jobId = String(message.jobId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(jobId)) {
    return { ok: false, code: 'BAD_JOB', message: '小鹅通导入请求无效，请重试。' };
  }
  let tab = null;
  let popupPrepared = false;
  try {
    if (context.launchSource === 'popup') {
      await preparePopupImport('xiaoe', jobId, settings.workbenchBase, targetUrl);
      popupPrepared = true;
    }
    tab = await chrome.tabs.create({ url: 'about:blank', active: true });
    await setXiaoePending(tab.id, {
      jobId,
      workbenchTabId: context.workbenchTabId,
      launchSource: context.launchSource,
      workbenchBase: settings.workbenchBase,
      sourceUrl: targetUrl,
      createdAt: Date.now(),
      state: 'waiting',
    });
    if (chrome.alarms) chrome.alarms.create(`vt-xiaoe-timeout:${tab.id}`, { delayInMinutes: 1 });
    await chrome.tabs.update(tab.id, { url: targetUrl });
    return { ok: true, jobId, message: '已打开小鹅通视频页，正在读取独立音频轨。' };
  } catch (error) {
    if (tab && tab.id) {
      await clearXiaoePending(tab.id).catch(() => {});
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
    const failure = error && error.message || '无法打开小鹅通视频页，请检查扩展权限。';
    if (popupPrepared) {
      await setPopupImportState({
        platform: 'xiaoe', jobId, state: 'error', workbenchBase: settings.workbenchBase,
        sourceUrl: targetUrl, message: failure,
      }).catch(() => {});
    }
    return { ok: false, code: 'TAB_OPEN_FAILED', message: failure };
  }
}

async function importCapturedXiaoe(message, sender) {
  const tabId = sender.tab && sender.tab.id;
  if (!tabId) return { ok: false, code: 'UNTRUSTED_SENDER' };
  if (xiaoeImportLocks.has(tabId)) return { ok: false, code: 'IMPORT_IN_PROGRESS' };
  xiaoeImportLocks.add(tabId);
  try {
    const pending = await getXiaoePending(tabId);
    if (!pending) return { ok: false, code: 'NO_PENDING_IMPORT' };
    if (pending.state === 'importing') return { ok: false, code: 'IMPORT_IN_PROGRESS' };
    await setXiaoePending(tabId, { ...pending, state: 'importing' });
    const result = await importXiaoeAudio(message, sender);
    await deliverXiaoeResult(tabId, result);
    return result;
  } finally {
    xiaoeImportLocks.delete(tabId);
  }
}

async function openXiaoeTask(message, sender) {
  const tabId = sender.tab && sender.tab.id;
  if (!tabId || !isXiaoeVideoUrl(sender.tab.url || '')) {
    return { ok: false, code: 'UNTRUSTED_SENDER', message: '只能从小鹅通视频页面打开任务。' };
  }
  const taskId = String(message.taskId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(taskId)) {
    return { ok: false, code: 'BAD_TASK', message: '任务标识无效。' };
  }
  let workbenchBase;
  try {
    const settings = await chrome.storage.local.get({ workbenchBase: DEFAULT_WORKBENCH });
    workbenchBase = normaliseWorkbench(settings.workbenchBase);
  } catch (error) {
    return { ok: false, code: 'BAD_SETTINGS', message: error.message || '工作台地址无效。' };
  }
  try {
    await chrome.tabs.update(tabId, { url: `${workbenchBase}/tasks/${encodeURIComponent(taskId)}` });
    return { ok: true };
  } catch (_) {
    return { ok: false, code: 'NAVIGATION_FAILED', message: '任务已创建，但当前标签页跳转失败。' };
  }
}

async function panelStatus(message, sender) {
  // 面板轮询加工进度用:让 YouTube 页面里的面板能显示语义分段/AI 笔记/章节,
  // 用户不必切回工作台。只读,鉴权仍走同一枚导入令牌。
  if (!sender.tab || !isPanelPageUrl(sender.tab.url || '')) {
    return { ok: false, code: 'UNTRUSTED_SENDER', message: '只能从已支持的视频页面查询。' };
  }
  const taskId = String(message.taskId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(taskId)) return { ok: false, code: 'BAD_TASK', message: '任务标识无效。' };
  let settings;
  try {
    settings = await chrome.storage.local.get({ workbenchBase: DEFAULT_WORKBENCH, importToken: '' });
    settings.workbenchBase = normaliseWorkbench(settings.workbenchBase);
  } catch (error) {
    return { ok: false, code: 'BAD_SETTINGS', message: error.message || '扩展设置无效。' };
  }
  const requestToken = settings.importToken.trim();
  if (!requestToken) return { ok: false, code: 'TOKEN_MISSING', message: '尚未配置导入令牌。' };
  try {
    const response = await fetch(`${settings.workbenchBase}/api/panel/${encodeURIComponent(taskId)}`, {
      headers: { 'X-Import-Token': requestToken },
    });
    if (response.status === 401) return { ok: false, code: 'TOKEN_INVALID', message: '导入令牌无效或已吊销。' };
    if (response.status === 404) return { ok: false, code: 'TASK_NOT_FOUND', message: '任务不存在，或你已切换到无权访问它的账号。' };
    if (!response.ok) return { ok: false, code: 'STATUS_FAILED', message: `读取进度失败（${response.status}）` };
    const data = await response.json();
    // 请求途中令牌被替换时，绝不能把旧账号响应交还给页面面板。
    if (!(await credentialsStillMatch(settings.workbenchBase, requestToken))) {
      return { ok: false, code: 'CREDENTIAL_CHANGED', message: '工作台账号已切换。' };
    }
    return { ok: true, data, workbenchBase: settings.workbenchBase };
  } catch (_) {
    return { ok: false, code: 'WORKBENCH_UNREACHABLE', message: '工作台连接中断' };
  }
}

async function readMainWorldPlayer(sender) {
  if (!sender.tab || !isYouTubeWatchUrl(sender.tab.url || '')) return { ok: false, player: null };
  try {
    const result = await chrome.scripting.executeScript({
      target: { tabId: sender.tab.id },
      world: 'MAIN',
      func: () => {
        const player = window.ytInitialPlayerResponse;
        return player ? { captions: player.captions || null, videoDetails: player.videoDetails || null } : null;
      },
    });
    return { ok: true, player: result[0] && result[0].result };
  } catch (_) {
    return { ok: false, player: null };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === 'VT_POPUP_CONNECTION') {
    if (!isPopupSender(sender)) {
      sendResponse({ ok: false, code: 'UNTRUSTED_SENDER' });
      return false;
    }
    chrome.storage.local.get({ importToken: '' }).then((settings) => {
      sendResponse({ ok: true, configured: Boolean(String(settings.importToken || '').trim()) });
    }).catch(() => sendResponse({ ok: false, configured: false }));
    return true;
  }
  if (message && message.type === 'VT_POPUP_STATE') {
    if (!isPopupSender(sender)) {
      sendResponse({ ok: false, code: 'UNTRUSTED_SENDER' });
      return false;
    }
    getPopupImportState().then(async (state) => {
      const taskActive = state && state.state === 'success' && ['pending', 'processing'].includes(state.taskStatus);
      if (state && !taskActive && !['waiting', 'importing', 'attention'].includes(state.state)) await setPopupBadge('');
      sendResponse({ ok: true, state });
    }).catch(() => sendResponse({ ok: false, state: null }));
    return true;
  }
  if (message && message.type === 'VT_TASK_LOOKUP') {
    lookupPlatformTask(message, sender).then(sendResponse).catch(() => {
      sendResponse({ ok: false, code: 'UNEXPECTED', message: '无法查询当前视频任务。' });
    });
    return true;
  }
  if (message && message.type === 'VT_TASK_STATUS') {
    getPlatformTaskStatus(message, sender).then(sendResponse).catch(() => {
      sendResponse({ ok: false, code: 'UNEXPECTED', message: '无法读取任务进度。' });
    });
    return true;
  }
  if (message && message.type === 'VT_IMPORT_TRANSCRIPT') {
    importTranscript(message, sender).then(sendResponse).catch((error) => {
      sendResponse({ ok: false, code: 'UNEXPECTED_IMPORT_ERROR', message: error.message || '导入时发生未知错误。' });
    });
    return true;
  }
  if (message && message.type === 'VT_IMPORT_DOUYIN_AUDIO') {
    importDouyinAudio(message, sender).then(sendResponse).catch(() => {
      sendResponse({ ok: false, code: 'UNEXPECTED_IMPORT_ERROR', message: '抖音导入时发生未知错误。' });
    });
    return true;
  }
  if (message && message.type === 'VT_DOUYIN_MEDIA_CAPTURED') {
    importCapturedDouyin(message, sender).then(sendResponse).catch(() => {
      sendResponse({ ok: false, code: 'UNEXPECTED_IMPORT_ERROR', message: '抖音自动导入失败。' });
    });
    return true;
  }
  if (message && message.type === 'VT_IMPORT_XIAOE_AUDIO') {
    importXiaoeAudio(message, sender).then(sendResponse).catch(() => {
      sendResponse({ ok: false, code: 'UNEXPECTED_IMPORT_ERROR', message: '小鹅通导入时发生未知错误。' });
    });
    return true;
  }
  if (message && message.type === 'VT_XIAOE_MEDIA_CAPTURED') {
    // 续签用的课程页不走导入:它只补一张新签名,不碰后端,也不会重复创建任务。
    (async () => {
      const tabId = sender.tab && sender.tab.id;
      if (tabId) {
        const refreshed = await completeXiaoePlaybackRefresh(tabId, message);
        if (refreshed) return refreshed;
      }
      return importCapturedXiaoe(message, sender);
    })().then(sendResponse).catch(() => {
      sendResponse({ ok: false, code: 'UNEXPECTED_IMPORT_ERROR', message: '小鹅通自动导入失败。' });
    });
    return true;
  }
  if (message && message.type === 'VT_XIAOE_REFRESH_PLAYBACK') {
    startXiaoePlaybackRefresh(message, sender).then(sendResponse).catch(() => {
      sendResponse({ ok: false, code: 'UNEXPECTED_REFRESH_ERROR', message: '无法开始恢复画面。' });
    });
    return true;
  }
  if (message && message.type === 'VT_XIAOE_OPEN_TASK') {
    openXiaoeTask(message, sender).then(sendResponse).catch(() => {
      sendResponse({ ok: false, code: 'UNEXPECTED_NAVIGATION_ERROR', message: '无法打开小鹅通任务页。' });
    });
    return true;
  }
  if (message && message.type === 'VT_XIAOE_GET_PLAYBACK') {
    getXiaoePlayback(message, sender).then(sendResponse).catch(() => {
      sendResponse({ ok: false, code: 'UNEXPECTED_PLAYBACK_ERROR' });
    });
    return true;
  }
  if (message && message.type === 'VT_DOUYIN_START') {
    startDouyinImport(message, sender).then(sendResponse).catch(() => {
      sendResponse({ ok: false, code: 'UNEXPECTED', message: '无法发起抖音转录。' });
    });
    return true;
  }
  if (message && message.type === 'VT_XIAOE_START') {
    startXiaoeLink(message, sender).then(sendResponse).catch(() => {
      sendResponse({ ok: false, code: 'UNEXPECTED', message: '无法打开小鹅通视频页。' });
    });
    return true;
  }
  if (message && message.type === 'VT_BILIBILI_START') {
    startBilibiliImport(message, sender).then(sendResponse).catch(() => {
      sendResponse({ ok: false, code: 'UNEXPECTED', message: '无法发起 B 站转录。' });
    });
    return true;
  }
  if (message && message.type === 'VT_YOUTUBE_START') {
    startYouTubeImport(message, sender).then(sendResponse).catch(() => {
      sendResponse({ ok: false, code: 'UNEXPECTED', message: '无法发起 YouTube 导入。' });
    });
    return true;
  }
  if (message && message.type === 'VT_DOUYIN_NEEDS_ATTENTION') {
    requestDouyinAttention(sender).then(sendResponse).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message && message.type === 'VT_READ_MAIN_PLAYER') {
    readMainWorldPlayer(sender).then(sendResponse);
    return true;
  }
  if (message && message.type === 'VT_PANEL_STATUS') {
    panelStatus(message, sender).then(sendResponse).catch(() => {
      sendResponse({ ok: false, code: 'UNEXPECTED', message: '读取进度失败' });
    });
    return true;
  }
  if (message && message.type === 'VT_PAIR') {
    // 工作台页面点「连接扩展」后送来的配对信息:免去手动复制粘贴令牌。
    const base = normaliseWorkbench(message.base || '');
    const token = String(message.token || '').trim();
    if (!base || !token) { sendResponse({ ok: false }); return false; }
    chrome.storage.local.set({ workbenchBase: base, importToken: token })
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (message && message.type === 'VT_PAIR_STATUS') {
    // 工作台问「我这个站点你配好了没」。只回一个布尔值,不回令牌本身——
    // 页面主世界拿不到令牌是这套设计的前提。
    const base = normaliseWorkbench(message.base || '');
    chrome.storage.local.get({ workbenchBase: DEFAULT_WORKBENCH, importToken: '' })
      .then((settings) => sendResponse({
        paired: Boolean(String(settings.importToken || '').trim())
          && normaliseWorkbench(settings.workbenchBase) === base,
      }))
      .catch(() => sendResponse({ paired: false }));
    return true;
  }
  return false;
});

if (chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener(async (alarm) => {
    const name = String(alarm.name || '');
    const youtube = name.match(/^vt-youtube-timeout:(\d+)$/);
    if (youtube) {
      await deliverYouTubeResult(Number(youtube[1]), {
        ok: false,
        code: 'YOUTUBE_TIMEOUT',
        message: 'YouTube 页面没有在等待时间内返回字幕，请重新提交链接。',
      });
      return;
    }
    const douyin = name.match(/^vt-douyin-timeout:(\d+)$/);
    if (douyin) {
      await deliverDouyinResult(Number(douyin[1]), {
        ok: false,
        code: 'DOUYIN_TIMEOUT',
        message: '抖音页面在一分钟内没有返回独立音频轨，请确认链接可公开播放后重试。',
      });
      return;
    }
    const refresh = name.match(/^vt-xiaoe-refresh:(\d+)$/);
    if (refresh) {
      const tabId = Number(refresh[1]);
      await failXiaoePlaybackRefresh(tabId, {
        ok: false,
        code: 'REFRESH_TIMEOUT',
        message: '课程页在一分钟内没有返回新的画面地址，请确认小鹅通仍是登录状态后重试。',
      });
      try { await chrome.tabs.remove(tabId); } catch (_) { /* 可能已被关闭。 */ }
      return;
    }
    const xiaoe = name.match(/^vt-xiaoe-timeout:(\d+)$/);
    if (!xiaoe) return;
    await deliverXiaoeResult(Number(xiaoe[1]), {
      ok: false,
      code: 'XIAOE_TIMEOUT',
      message: '小鹅通页面在一分钟内没有返回独立音频轨，请刷新视频页后重试。',
    });
  });
}

if (chrome.tabs && chrome.tabs.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === 'complete') maybeStartYouTubeExtraction(tabId).catch(() => {});
  });
}

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    // 用户在前台模式下自己关掉了续签页,详情页要立刻停止转圈。
    failXiaoePlaybackRefresh(tabId, {
      ok: false, code: 'REFRESH_TAB_CLOSED', message: '课程页已关闭，画面没有恢复。',
    }).catch(() => {});
    getYouTubePending(tabId).then(async (pending) => {
      if (!pending) return;
      try {
        await publishPlatformResult('youtube', pending, {
          ok: false, code: 'YOUTUBE_TAB_CLOSED', message: 'YouTube 临时页面已关闭，请重新提交链接。',
        });
      } catch (_) { /* Workbench may have been closed. */ }
      await clearYouTubePending(tabId).catch(() => {});
    }).catch(() => {});
    getDouyinPending(tabId).then(async (pending) => {
      if (!pending) return;
      try {
        await publishPlatformResult('douyin', pending, {
          ok: false, code: 'DOUYIN_TAB_CLOSED', message: '抖音临时页面已关闭，请重新提交链接。',
        });
      } catch (_) { /* Workbench may have been closed. */ }
      await clearDouyinPending(tabId).catch(() => {});
    }).catch(() => {});
    getXiaoePending(tabId).then(async (pending) => {
      if (!pending) return;
      try {
        await publishPlatformResult('xiaoe', pending, {
          ok: false, code: 'XIAOE_TAB_CLOSED', message: '小鹅通视频页已关闭，请重新提交链接。',
        });
      } catch (_) { /* Workbench may have been closed. */ }
      await clearXiaoePending(tabId).catch(() => {});
    }).catch(() => {});
  });
}

if (chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && (changes.importToken || changes.workbenchBase)) {
      chrome.storage.local.remove(DOUYIN_TASKS_KEY).catch(() => {});
      clearXiaoePlaybackCache().catch(() => {});
    }
  });
}

// service worker 每次唤醒都会重跑顶层代码,借这个时机扫掉已经过期的签名。
if (chrome.storage && chrome.storage.local && !globalThis.__VT_TEST__) {
  pruneXiaoePlaybackCache().catch(() => {});
}

if (globalThis.__VT_TEST__) {
  globalThis.__VT_TEST__.background = {
    importTranscript, importDouyinAudio, importXiaoeAudio, importCapturedXiaoe, deliverXiaoeResult, openXiaoeTask,
    normaliseDouyinPayload, normaliseXiaoePayload, normaliseXiaoePlaybackUrl,
    rememberXiaoePlayback, getXiaoePlayback, pruneXiaoePlaybackCache, xiaoePlaybackExpiry,
    startXiaoePlaybackRefresh, completeXiaoePlaybackRefresh, failXiaoePlaybackRefresh,
    normaliseYouTubeLaunchUrl, normaliseBilibiliLaunchUrl,
    normaliseXiaoeLaunchUrl, isXiaoeVideoUrl,
    startYouTubeImport, startBilibiliImport, startDouyinImport, startXiaoeLink,
    lookupPlatformTask, getPlatformTaskStatus, maybeStartYouTubeExtraction, getPopupImportState,
  };
}
