'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const EXTENSION = path.resolve(__dirname, '..');
const VIDEO_ID = 'v_698c6dd8e4b0694c5b8868be';
const PAGE_URL = `https://appezrn4igg1968.h5.xet.pomoho.com/p/course/video/${VIDEO_ID}?product_id=course_39WEKNdE47BQgPKkkDBtAoIejU5`;
const AUDIO_URL = 'https://encrypt-k-vod.xet.tech/course/audio.mp3?sign=short-lived';
const VIDEO_URL = 'https://encrypt-k-vod.xet.tech/course/drm/video.m3u8?sign=short-lived';
const XIAOE_MAX_TTL = 24 * 60 * 60 * 1000;

function loadScript(file, context) {
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(EXTENSION, file), 'utf8'), context, { filename: file });
}

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

test('Xiaoe MAIN observer exports one bounded trusted HLS URL without response secrets', async () => {
  const posts = [];
  const pageListeners = [];
  function FakeXHR() {}
  FakeXHR.prototype.open = function open() {};
  FakeXHR.prototype.send = function send() {};
  FakeXHR.prototype.addEventListener = function addEventListener() {};
  const windowObject = {
    addEventListener(type, listener) { if (type === 'message') pageListeners.push(listener); },
    postMessage(message, origin) { posts.push({ message, origin }); },
    async fetch(url) {
      const body = String(url).includes('detail_info.get') ? {
        data: { video_info: {
          resource_id: VIDEO_ID,
          video_audio_url: AUDIO_URL,
          video_length: 388.94,
          title: 'LLM HelloWorld',
          play_sign: 'must-not-cross-worlds',
        } },
      } : {
        data: {
          decoy: 'https://encrypt-k-vod.xet.tech.evil.test/course/drm/video.m3u8',
          nested: [{ url: VIDEO_URL, key: 'must-not-cross-worlds' }],
        },
      };
      return { clone() { return { async json() { return body; } }; } };
    },
  };
  const context = {
    URL,
    Promise,
    Object,
    location: {
      origin: 'https://appezrn4igg1968.h5.xet.pomoho.com',
      href: PAGE_URL,
      pathname: `/p/course/video/${VIDEO_ID}`,
    },
    document: { title: 'LLM HelloWorld' },
    window: windowObject,
    XMLHttpRequest: FakeXHR,
  };
  loadScript('xiaoe-inject.js', context);
  await context.window.fetch(`${context.location.origin}/xe.course.business_go.video.detail_info.get/1.0.0`);
  await flush();
  await context.window.fetch(`${context.location.origin}/xe.material-center.play/getPlayUrl`);
  await flush();

  assert.equal(posts.length, 2);
  const captured = posts[1].message.payload;
  assert.equal(captured.audioUrl, AUDIO_URL);
  assert.equal(captured.videoUrl, VIDEO_URL);
  assert.deepEqual(Object.keys(captured).sort(), ['audioUrl', 'duration', 'sourceUrl', 'title', 'videoId', 'videoUrl']);
  assert.equal(JSON.stringify(captured).includes('must-not-cross-worlds'), false);
  assert.equal(pageListeners.length, 1);
});

test('Xiaoe content bridge rejects forged page events and imports without panel globals', async () => {
  let pageMessage;
  let extensionMessage;
  let importCalls = 0;
  const openedTasks = [];
  const windowObject = {
    addEventListener(type, listener) { if (type === 'message') pageMessage = listener; },
    postMessage() {},
  };
  const context = {
    URL,
    Promise,
    setTimeout,
    clearTimeout,
    location: {
      origin: 'https://appezrn4igg1968.h5.xet.pomoho.com',
      pathname: `/p/course/video/${VIDEO_ID}`,
    },
    window: windowObject,
    chrome: {
      runtime: {
        async sendMessage(message) {
          if (message.type === 'VT_XIAOE_MEDIA_CAPTURED') return { ok: false, code: 'NO_PENDING_IMPORT' };
          if (message.type === 'VT_IMPORT_XIAOE_AUDIO') {
            importCalls += 1;
            return { ok: true, taskId: 'xiaoe-task', workbenchBase: 'http://127.0.0.1:8765' };
          }
          if (message.type === 'VT_XIAOE_OPEN_TASK') {
            openedTasks.push(message.taskId);
            return { ok: true };
          }
          throw new Error(`unexpected message: ${message.type}`);
        },
        onMessage: { addListener(listener) { extensionMessage = listener; } },
      },
    },
  };
  loadScript('xiaoe-content.js', context);

  const goodPayload = {
    videoId: VIDEO_ID,
    sourceUrl: PAGE_URL,
    title: 'LLM HelloWorld',
    duration: 388.94,
    audioUrl: AUDIO_URL,
    videoUrl: VIDEO_URL,
  };
  pageMessage({
    source: windowObject,
    origin: 'https://evil.test',
    data: { source: 'vt-xiaoe-main-v2', type: 'VT_XIAOE_MEDIA', payload: goodPayload },
  });
  pageMessage({
    source: windowObject,
    origin: context.location.origin,
    data: { source: 'vt-xiaoe-main-v2', type: 'VT_XIAOE_MEDIA', payload: { ...goodPayload, videoId: 'v_wrong123' } },
  });
  let state;
  extensionMessage({ type: 'VT_GET_XIAOE_STATE' }, {}, (value) => { state = value; });
  assert.equal(state.mediaReady, false, 'cross-origin and wrong-video metadata stay quarantined');

  pageMessage({
    source: windowObject,
    origin: context.location.origin,
    data: { source: 'vt-xiaoe-main-v2', type: 'VT_XIAOE_MEDIA', payload: goodPayload },
  });
  const result = await new Promise((resolve) => {
    extensionMessage({ type: 'VT_XIAOE_EXTRACT' }, {}, resolve);
  });
  assert.equal(result.ok, true);
  assert.equal(importCalls, 1);
  await new Promise((resolve) => setTimeout(resolve, 130));
  assert.deepEqual(openedTasks, ['xiaoe-task']);
  assert.equal(context.displayStatus, undefined, 'the bridge has no page-panel dependency');
});

test('Xiaoe background rejects hostile metadata, serialises duplicate clicks, and navigates in place', async () => {
  const session = {
    'xiaoePending:22': {
      jobId: 'xiaoe-popup-job',
      launchSource: 'popup',
      workbenchBase: 'http://127.0.0.1:8765',
      sourceUrl: PAGE_URL,
      state: 'waiting',
    },
  };
  // 画面签名改存 local(浏览器重启后仍在),所以 local 必须是真实的 store,不能返回固定对象。
  const local = { workbenchBase: 'http://127.0.0.1:8765', importToken: 'test-token' };
  const network = deferred();
  const fetchCalls = [];
  const updatedTabs = [];
  const removedTabs = [];
  const context = {
    URL,
    Promise,
    Set,
    JSON,
    Date,
    Number,
    Math,
    setTimeout,
    clearTimeout,
    fetch(url, options) { fetchCalls.push({ url, options }); return network.promise; },
    chrome: {
      storage: {
        local: {
          async get(query) {
            if (query === null || query === undefined) return { ...local };
            if (typeof query === 'string') return { [query]: local[query] };
            const out = {};
            for (const [key, fallback] of Object.entries(query)) {
              out[key] = key in local ? local[key] : fallback;
            }
            return out;
          },
          async set(values) { Object.assign(local, values); },
          async remove(keys) { [].concat(keys).forEach(key => { delete local[key]; }); },
        },
        session: {
          async get(key) { return { [key]: session[key] }; },
          async set(values) { Object.assign(session, values); },
          async remove(key) { delete session[key]; },
        },
        onChanged: { addListener() {} },
      },
      tabs: {
        async update(tabId, changes) { updatedTabs.push({ tabId, ...changes }); return { id: tabId, ...changes }; },
        async create() { throw new Error('same-tab navigation should succeed'); },
        async remove(tabId) { removedTabs.push(tabId); },
        async sendMessage() { return { ok: true }; },
        onUpdated: { addListener() {} },
        onRemoved: { addListener() {} },
      },
      alarms: { async clear() {}, create() {}, onAlarm: { addListener() {} } },
      runtime: { onMessage: { addListener() {} } },
      action: { async setBadgeText() {}, async setBadgeBackgroundColor() {} },
      scripting: { executeScript: async () => [] },
    },
    __VT_TEST__: {},
  };
  loadScript('background.js', context);
  const background = context.__VT_TEST__.background;
  const sender = { tab: { id: 22, url: PAGE_URL } };
  const goodPayload = {
    videoId: VIDEO_ID,
    sourceUrl: PAGE_URL,
    title: 'LLM HelloWorld',
    duration: 388.94,
    audioUrl: AUDIO_URL,
    videoUrl: VIDEO_URL,
  };

  for (const hostile of [
    { ...goodPayload, audioUrl: 'https://encrypt-k-vod.xet.tech.evil.test/audio.mp3' },
    { ...goodPayload, audioUrl: 'https://encrypt-k-vod.xet.tech/audio.m3u8' },
    { ...goodPayload, duration: 14_401 },
    { ...goodPayload, sourceUrl: `https://another.h5.xet.pomoho.com/p/course/video/${VIDEO_ID}` },
    { ...goodPayload, videoUrl: 'https://encrypt-k-vod.xet.tech.evil.test/course/drm/video.m3u8' },
    { ...goodPayload, videoUrl: 'https://encrypt-k-vod.xet.tech/course/video.m3u8' },
  ]) {
    assert.throws(() => background.normaliseXiaoePayload(hostile, PAGE_URL));
  }

  const first = background.importCapturedXiaoe({ payload: goodPayload }, sender);
  while (fetchCalls.length === 0) await flush();
  const second = await background.importCapturedXiaoe({ payload: goodPayload }, sender);
  assert.equal(second.code, 'IMPORT_IN_PROGRESS');
  assert.equal(fetchCalls.length, 1, 'rapid repeated clicks produce only one backend request');
  assert.equal(fetchCalls[0].options.body.includes(VIDEO_URL), false, 'HLS never reaches the workbench API');

  network.resolve({
    ok: true,
    status: 202,
    async json() { return { id: 'xiaoe-task', status: 'pending' }; },
  });
  const result = await first;
  assert.equal(result.ok, true);
  assert.equal(session['xiaoePending:22'], undefined);
  assert.equal(local['xiaoePlayback:xiaoe-task'].videoUrl, VIDEO_URL);
  assert.equal(session['xiaoePlayback:xiaoe-task'], undefined, 'playback survives a browser restart via local');
  assert.deepEqual(updatedTabs, [{ tabId: 22, url: 'http://127.0.0.1:8765/tasks/xiaoe-task' }]);
  assert.deepEqual(removedTabs, [], 'popup launches keep and replace the source tab');

  const badNavigation = await background.openXiaoeTask(
    { taskId: '../admin' },
    { tab: { id: 23, url: PAGE_URL } },
  );
  assert.equal(badNavigation.code, 'BAD_TASK');

  const playback = await background.getXiaoePlayback(
    { taskId: 'xiaoe-task' },
    { tab: { id: 22, url: 'http://127.0.0.1:8765/tasks/xiaoe-task' } },
  );
  assert.equal(playback.ok, true);
  assert.equal(playback.found, true);
  assert.equal(playback.videoUrl, VIDEO_URL);

  const leaked = await background.getXiaoePlayback(
    { taskId: 'xiaoe-task' },
    { tab: { id: 22, url: 'https://evil.test/tasks/xiaoe-task' } },
  );
  assert.equal(leaked.code, 'UNTRUSTED_SENDER');

  // 没有 `t` 的地址回退到保守的 4 小时;到点后读取即删除。
  assert.equal(
    local['xiaoePlayback:xiaoe-task'].expiresAt - local['xiaoePlayback:xiaoe-task'].createdAt,
    4 * 60 * 60 * 1000,
    'unsigned expiry falls back to four hours',
  );
  local['xiaoePlayback:xiaoe-task'].expiresAt = Date.now() - 1;
  const expired = await background.getXiaoePlayback(
    { taskId: 'xiaoe-task' },
    { tab: { id: 22, url: 'http://127.0.0.1:8765/tasks/xiaoe-task' } },
  );
  assert.equal(expired.found, false);
  assert.equal(local['xiaoePlayback:xiaoe-task'], undefined, 'expired playback credentials are deleted');

  // 签名自报的过期时刻优先于回退值,并被 24 小时上限兜住。
  const now = Date.now();
  const hex = t => Math.floor(t / 1000).toString(16);
  assert.equal(
    background.xiaoePlaybackExpiry(`${VIDEO_URL}&t=${hex(now + 12 * 3600_000)}`, now),
    Math.floor((now + 12 * 3600_000) / 1000) * 1000,
    'a signed twelve-hour window is honoured in full',
  );
  assert.equal(
    background.xiaoePlaybackExpiry(`${VIDEO_URL}&t=${hex(now + 400 * 3600_000)}`, now),
    now + XIAOE_MAX_TTL,
    'an absurd expiry is capped at twenty-four hours',
  );
  assert.equal(
    background.xiaoePlaybackExpiry(`${VIDEO_URL}&t=${hex(now - 3600_000)}`, now),
    now + 4 * 3600_000,
    'an already-expired signature falls back instead of storing a dead entry',
  );

  // local 不像 session 那样自动清空,过期条目必须被主动扫掉。
  local['xiaoePlayback:stale'] = { taskId: 'stale', videoUrl: VIDEO_URL, expiresAt: Date.now() - 1 };
  local['xiaoePlayback:fresh'] = { taskId: 'fresh', videoUrl: VIDEO_URL, expiresAt: Date.now() + 3600_000 };
  assert.equal(await background.pruneXiaoePlaybackCache(), 1);
  assert.equal(local['xiaoePlayback:stale'], undefined);
  assert.ok(local['xiaoePlayback:fresh'], 'unexpired playback is kept');
  assert.equal(local.importToken, 'test-token', 'pruning never touches unrelated local keys');
});

test('workbench bridge publishes only the playback entry for its URL task', async () => {
  const posts = [];
  const runtimeMessages = [];
  const backgroundListeners = [];
  const listeners = [];
  const windowObject = {
    addEventListener(type, listener) { if (type === 'message') listeners.push(listener); },
    postMessage(message, origin) { posts.push({ message, origin }); },
  };
  const context = {
    Promise,
    location: {
      origin: 'http://127.0.0.1:8765',
      pathname: '/tasks/xiaoe-task',
    },
    window: windowObject,
    chrome: {
      runtime: {
        async sendMessage(message) {
          runtimeMessages.push({ type: message.type, taskId: message.taskId, mode: message.mode });
          if (message.type === 'VT_XIAOE_REFRESH_PLAYBACK') return { ok: true, taskId: 'xiaoe-task' };
          return { ok: true, found: true, taskId: 'xiaoe-task', videoUrl: VIDEO_URL, expiresAt: 1_700_000_000_000 };
        },
        onMessage: { addListener(fn) { backgroundListeners.push(fn); } },
      },
    },
  };
  loadScript('xiaoe-workbench.js', context);
  await flush();
  assert.deepEqual(runtimeMessages, [{ type: 'VT_XIAOE_GET_PLAYBACK', taskId: 'xiaoe-task', mode: undefined }]);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].origin, 'http://127.0.0.1:8765');
  assert.equal(posts[0].message.source, 'vt-xiaoe-workbench-v1');
  assert.equal(posts[0].message.type, 'VT_XIAOE_PLAYBACK');
  assert.equal(posts[0].message.taskId, 'xiaoe-task');
  assert.equal(posts[0].message.videoUrl, VIDEO_URL);
  assert.equal(posts[0].message.expiresAt, 1_700_000_000_000, 'the page learns when the picture expires');
  listeners[0]({
    source: windowObject,
    origin: 'https://evil.test',
    data: { source: 'vt-xiaoe-workbench-v1', type: 'VT_XIAOE_PLAYBACK_REQUEST' },
  });
  await flush();
  assert.equal(posts.length, 1, 'cross-origin requests cannot trigger playback disclosure');

  // 续签只能由本任务的详情页发起,且模式原样透传给 background。
  listeners[0]({
    source: windowObject,
    origin: 'https://evil.test',
    data: { source: 'vt-xiaoe-workbench-v1', type: 'VT_XIAOE_REFRESH_REQUEST', taskId: 'xiaoe-task', mode: 'background' },
  });
  await flush();
  assert.equal(runtimeMessages.length, 1, 'a cross-origin page cannot trigger a refresh');

  listeners[0]({
    source: windowObject,
    origin: 'http://127.0.0.1:8765',
    data: { source: 'vt-xiaoe-workbench-v1', type: 'VT_XIAOE_REFRESH_REQUEST', taskId: 'other-task', mode: 'background' },
  });
  await flush();
  assert.equal(runtimeMessages.length, 1, 'the bridge only refreshes the task whose page it runs on');

  listeners[0]({
    source: windowObject,
    origin: 'http://127.0.0.1:8765',
    data: { source: 'vt-xiaoe-workbench-v1', type: 'VT_XIAOE_REFRESH_REQUEST', taskId: 'xiaoe-task', mode: 'background' },
  });
  await flush();
  assert.deepEqual(runtimeMessages[1], { type: 'VT_XIAOE_REFRESH_PLAYBACK', taskId: 'xiaoe-task', mode: 'background' });

  // background 回报失败时,页面必须收到失败事件才能停止转圈。
  const before = posts.length;
  backgroundListeners[0]({
    type: 'VT_XIAOE_PLAYBACK_REFRESHED',
    taskId: 'xiaoe-task',
    result: { ok: false, code: 'REFRESH_TIMEOUT', message: '超时' },
  });
  await flush();
  assert.equal(posts[before].message.type, 'VT_XIAOE_REFRESH_FAILED');
  assert.equal(posts[before].message.result.code, 'REFRESH_TIMEOUT');
});

test('playback refresh reopens the course page, stores only a new signature, and never calls the backend', async () => {
  const session = {};
  const local = { workbenchBase: 'http://127.0.0.1:8765', importToken: 'test-token' };
  const fetchCalls = [];
  const createdTabs = [];
  const removedTabs = [];
  const sentMessages = [];
  const alarms = [];
  const SIGNED = `${VIDEO_URL}&t=${Math.floor((Date.now() + 12 * 3600_000) / 1000).toString(16)}`;
  const context = {
    URL, Promise, Set, JSON, Date, Number, Math, setTimeout, clearTimeout,
    fetch(url, options) { fetchCalls.push({ url, options }); return Promise.resolve({ ok: true, status: 200, async json() { return {}; } }); },
    chrome: {
      storage: {
        local: {
          async get(query) {
            if (query === null || query === undefined) return { ...local };
            if (typeof query === 'string') return { [query]: local[query] };
            const out = {};
            for (const [key, fallback] of Object.entries(query)) out[key] = key in local ? local[key] : fallback;
            return out;
          },
          async set(values) { Object.assign(local, values); },
          async remove(keys) { [].concat(keys).forEach(key => { delete local[key]; }); },
        },
        session: {
          async get(key) { return { [key]: session[key] }; },
          async set(values) { Object.assign(session, values); },
          async remove(key) { delete session[key]; },
        },
        onChanged: { addListener() {} },
      },
      tabs: {
        async create(options) { createdTabs.push(options); return { id: 77, ...options }; },
        async update() { return {}; },
        async remove(tabId) { removedTabs.push(tabId); },
        async sendMessage(tabId, message) { sentMessages.push({ tabId, message }); return { ok: true }; },
        onUpdated: { addListener() {} },
        onRemoved: { addListener() {} },
      },
      alarms: { async clear() {}, create(name) { alarms.push(name); }, onAlarm: { addListener() {} } },
      runtime: { onMessage: { addListener() {} } },
      action: { async setBadgeText() {}, async setBadgeBackgroundColor() {} },
      scripting: { executeScript: async () => [] },
    },
    __VT_TEST__: {},
  };
  loadScript('background.js', context);
  const background = context.__VT_TEST__.background;
  const detailTab = { tab: { id: 9, url: 'http://127.0.0.1:8765/tasks/xiaoe-task' } };

  // 只有工作台自己的该任务详情页可以发起续签。
  const foreign = await background.startXiaoePlaybackRefresh({ taskId: 'xiaoe-task', sourceUrl: PAGE_URL }, { tab: { id: 9, url: 'https://evil.test/tasks/xiaoe-task' } });
  assert.equal(foreign.code, 'UNTRUSTED_SENDER');
  const otherTask = await background.startXiaoePlaybackRefresh({ taskId: 'other-task', sourceUrl: PAGE_URL }, detailTab);
  assert.equal(otherTask.code, 'UNTRUSTED_SENDER');

  // 详情页不能把扩展当成"打开任意网页"的跳板。
  for (const hostile of ['https://evil.test/p/course/video/v_1', 'https://appezrn4igg1968.h5.xet.pomoho.com/p/course/other', 'javascript:alert(1)']) {
    const blocked = await background.startXiaoePlaybackRefresh({ taskId: 'xiaoe-task', sourceUrl: hostile }, detailTab);
    assert.equal(blocked.ok, false, `refused to open ${hostile}`);
  }
  assert.deepEqual(createdTabs, [], 'no tab is opened for a rejected target');

  // 静默模式开后台标签页,前台模式开可见标签页。
  const silent = await background.startXiaoePlaybackRefresh({ taskId: 'xiaoe-task', sourceUrl: PAGE_URL, mode: 'background' }, detailTab);
  assert.equal(silent.ok, true);
  assert.equal(createdTabs[0].active, false, 'silent refresh uses an inactive tab');
  assert.deepEqual(alarms, ['vt-xiaoe-refresh:77'], 'a refresh cannot hang forever');
  assert.equal(fetchCalls.length, 0, 'starting a refresh performs no backend request');

  // 抓到新签名:只写 local,不发任何后端请求,并原样告诉详情页新的过期时刻。
  const done = await background.completeXiaoePlaybackRefresh(77, {
    payload: { videoId: VIDEO_ID, sourceUrl: PAGE_URL, title: 'LLM HelloWorld', duration: 388.94, audioUrl: AUDIO_URL, videoUrl: SIGNED },
  });
  assert.equal(done.ok, true);
  assert.equal(fetchCalls.length, 0, 'refreshing never calls the workbench API');
  assert.equal(local['xiaoePlayback:xiaoe-task'].videoUrl, SIGNED);
  assert.equal(done.expiresAt, local['xiaoePlayback:xiaoe-task'].expiresAt);
  assert.ok(done.expiresAt - Date.now() > 11 * 3600_000, 'the fresh twelve-hour window is adopted');
  assert.equal(sentMessages[0].tabId, 9);
  assert.equal(sentMessages[0].message.type, 'VT_XIAOE_PLAYBACK_REFRESHED');
  assert.equal(sentMessages[0].message.result.ok, true);
  assert.deepEqual(removedTabs, [77], 'the refresh tab is always cleaned up');
  assert.equal(session['xiaoeRefresh:77'], undefined);

  // 课程页没给出可播地址时,详情页必须收到明确失败而不是一直转圈。
  await background.startXiaoePlaybackRefresh({ taskId: 'xiaoe-task', sourceUrl: PAGE_URL, mode: 'foreground' }, detailTab);
  assert.equal(createdTabs[1].active, true, 'foreground refresh is visible to the user');
  const failed = await background.completeXiaoePlaybackRefresh(77, { payload: { videoId: VIDEO_ID, videoUrl: 'https://evil.test/drm/x.m3u8' } });
  assert.equal(failed.ok, false);
  assert.equal(sentMessages[1].message.result.ok, false);
  assert.equal(fetchCalls.length, 0);

  // 已过期或不存在的续签不会误伤其它标签页。
  const noop = await background.completeXiaoePlaybackRefresh(4242, { payload: { videoUrl: SIGNED } });
  assert.equal(noop, null, 'an unrelated tab is not treated as a refresh');
});

// 同一条任务现在有两个详情页地址:老页面 /tasks/<id> 与重构版 /next/tasks/<id>。
// 画面签名对两者是同一件东西,但「可信发送方」的判据不能因此变松 —— 任务 id
// 仍须精确匹配,别的路径一概不认。
test('playback credentials reach both detail page paths and nothing else', async () => {
  const local = {
    workbenchBase: 'http://127.0.0.1:8765',
    'xiaoePlayback:xiaoe-task': {
      taskId: 'xiaoe-task',
      videoUrl: VIDEO_URL,
      workbenchBase: 'http://127.0.0.1:8765',
      createdAt: Date.now(),
      expiresAt: Date.now() + 3600_000,
    },
  };
  const context = {
    URL, Promise, Set, JSON, Date, Number, Math, setTimeout, clearTimeout,
    fetch() { throw new Error('reading a stored signature must not touch the network'); },
    chrome: {
      storage: {
        local: {
          async get(query) {
            if (query === null || query === undefined) return { ...local };
            if (typeof query === 'string') return { [query]: local[query] };
            const out = {};
            for (const [key, fallback] of Object.entries(query)) {
              out[key] = key in local ? local[key] : fallback;
            }
            return out;
          },
          async set(values) { Object.assign(local, values); },
          async remove(keys) { [].concat(keys).forEach(key => { delete local[key]; }); },
        },
        session: { async get() { return {}; }, async set() {}, async remove() {} },
        onChanged: { addListener() {} },
      },
      tabs: { onUpdated: { addListener() {} }, onRemoved: { addListener() {} } },
      alarms: { async clear() {}, create() {}, onAlarm: { addListener() {} } },
      runtime: { onMessage: { addListener() {} } },
      action: { async setBadgeText() {}, async setBadgeBackgroundColor() {} },
      scripting: { executeScript: async () => [] },
    },
    __VT_TEST__: {},
  };
  loadScript('background.js', context);
  const background = context.__VT_TEST__.background;
  const ask = url => background.getXiaoePlayback({ taskId: 'xiaoe-task' }, { tab: { id: 7, url } });

  for (const url of [
    'http://127.0.0.1:8765/tasks/xiaoe-task',
    'http://127.0.0.1:8765/next/tasks/xiaoe-task',
  ]) {
    const granted = await ask(url);
    assert.equal(granted.found, true, url);
    assert.equal(granted.videoUrl, VIDEO_URL, url);
  }

  for (const url of [
    'http://127.0.0.1:8765/next/tasks/other-task',
    'http://127.0.0.1:8765/next/tasks/xiaoe-task/extra',
    'http://127.0.0.1:8765/next/next/tasks/xiaoe-task',
    'http://127.0.0.1:8765/tasks',
    'http://127.0.0.1:8765/',
    'https://evil.test/next/tasks/xiaoe-task',
  ]) {
    const refused = await ask(url);
    assert.equal(refused.code, 'UNTRUSTED_SENDER', url);
  }
});

test('the workbench bridge also runs on the rebuilt detail page', async () => {
  const posts = [];
  const context = {
    Promise,
    location: { origin: 'http://127.0.0.1:8765', pathname: '/next/tasks/xiaoe-task' },
    window: {
      addEventListener() {},
      postMessage(message, origin) { posts.push({ message, origin }); },
    },
    chrome: {
      runtime: {
        async sendMessage() {
          return { ok: true, found: true, taskId: 'xiaoe-task', videoUrl: VIDEO_URL, expiresAt: null };
        },
        onMessage: { addListener() {} },
      },
    },
  };
  loadScript('xiaoe-workbench.js', context);
  await flush();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].message.type, 'VT_XIAOE_PLAYBACK');
  assert.equal(posts[0].message.taskId, 'xiaoe-task');
});
