'use strict';

// These tests intentionally run with plain `node --test`: Chrome APIs and delayed network
// responses are simulated in a VM, while the production extension scripts themselves execute.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const EXTENSION = path.resolve(__dirname, '..');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function loadScript(file, context) {
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(EXTENSION, file), 'utf8'), context, { filename: file });
}

function emptyDocument() {
  return {
    title: 'Old video - YouTube',
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({
      dataset: {}, style: {}, append() {}, appendChild() {}, remove() {}, addEventListener() {},
      setAttribute() {}, getAttribute() { return ''; }, replaceChildren() {}, querySelector() { return null; },
    }),
    createTextNode: (text) => ({ textContent: text }),
    documentElement: { append() {} },
    body: { append() {} },
  };
}

test('navigation invalidates an old import and its finally cannot unlock the new import', async () => {
  const fetches = [];
  const navigation = [];
  const shownSegments = [];
  let contentMessage;
  const context = {
    URL,
    Promise,
    Math,
    Date,
    setTimeout,
    clearTimeout,
    location: { href: 'https://www.youtube.com/watch?v=old-video' },
    navigator: { language: 'en', languages: ['en'] },
    document: emptyDocument(),
    window: {
      setTimeout,
      clearTimeout,
      addEventListener(type, listener) { if (type === 'yt-navigate-finish') navigation.push(listener); },
      removeEventListener() {},
    },
    vtShowMessage() {},
    vtShowSegments(segments) { shownSegments.push(segments); },
    vtResetPanel() {},
    displayStatus() {},
    fetch() {
      const next = deferred();
      fetches.push(next);
      return next.promise;
    },
    chrome: {
      runtime: {
        getURL: () => 'chrome-extension://test/inject.js',
        sendMessage: async () => ({ ok: true, taskId: 'unexpected' }),
        onMessage: { addListener(listener) { contentMessage = listener; } },
      },
      storage: { onChanged: { addListener() {} } },
    },
    __VT_TEST__: {},
  };
  loadScript('content.js', context);

  const oldResponses = [];
  contentMessage({ type: 'VT_EXTRACT' }, {}, (response) => oldResponses.push(response));
  assert.equal(fetches.length, 1);

  context.location.href = 'https://www.youtube.com/watch?v=new-video';
  navigation[0]();
  contentMessage({ type: 'VT_EXTRACT' }, {}, () => {});
  assert.equal(fetches.length, 2, 'a navigation may start one new import');

  fetches[0].resolve({ ok: true, text: async () => '{}' });
  await new Promise((resolve) => setImmediate(resolve));

  // The old promise has settled, but its guarded finally must not clear the new import lock.
  contentMessage({ type: 'VT_EXTRACT' }, {}, () => {});
  assert.equal(fetches.length, 2, 'the old import did not unlock the still-running new import');
  assert.equal(shownSegments.length, 0, 'the old video never writes subtitle data into the new panel');
  assert.equal(oldResponses[0].code, 'IMPORT_SUPERSEDED');
});

test('an import response captured with an old token is discarded after credentials change', async () => {
  const network = deferred();
  let settings = { workbenchBase: 'https://first.example', importToken: 'token-a' };
  const context = {
    URL,
    Promise,
    Set,
    JSON,
    fetch: () => network.promise,
    chrome: {
      storage: {
        local: {
          get: async () => ({ ...settings }),
          set: async () => {},
        },
      },
      runtime: { onMessage: { addListener() {} } },
      scripting: { executeScript: async () => [] },
    },
    __VT_TEST__: {},
  };
  loadScript('background.js', context);

  const result = context.__VT_TEST__.background.importTranscript(
    { payload: { segments: [{ start: 0, text: 'old account subtitle' }] } },
    { tab: { url: 'https://www.youtube.com/watch?v=current' } },
  );
  await Promise.resolve();
  settings = { workbenchBase: 'https://second.example', importToken: 'token-b' };
  network.resolve({ ok: true, status: 202, json: async () => ({ id: 'old-task', segments: 1 }) });

  const response = await result;
  assert.equal(response.ok, false);
  assert.equal(response.code, 'CREDENTIAL_CHANGED');
});

test('workbench and popup YouTube links use inactive pages with isolated result delivery', async () => {
  const session = {};
  const workbenchMessages = [];
  const removedTabs = [];
  const badges = [];
  const tabs = new Map([[10, { id: 10, url: 'http://127.0.0.1:8765/' }]]);
  const context = {
    URL,
    Promise,
    Set,
    JSON,
    Date,
    setTimeout,
    clearTimeout,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
    chrome: {
      storage: {
        local: {
          get: async () => ({ workbenchBase: 'http://127.0.0.1:8765', importToken: 'test-token' }),
          set: async () => {},
          remove: async () => {},
        },
        session: {
          async get(key) { return { [key]: session[key] }; },
          async set(values) { Object.assign(session, values); },
          async remove(key) { delete session[key]; },
        },
        onChanged: { addListener() {} },
      },
      tabs: {
        async create(options) {
          assert.equal(options.url, 'about:blank');
          assert.equal(options.active, false);
          const tab = { id: 20, url: options.url };
          tabs.set(tab.id, tab);
          return tab;
        },
        async update(tabId, changes) {
          const tab = tabs.get(tabId);
          Object.assign(tab, changes);
          return tab;
        },
        async get(tabId) { return tabs.get(tabId); },
        async sendMessage(tabId, message) {
          if (tabId === 20 && message.type === 'VT_GET_PAGE_STATE') {
            return { ok: true, isWatchPage: true, videoId: 'abc123XYZ90' };
          }
          if (tabId === 20 && message.type === 'VT_EXTRACT') {
            return { ok: true, taskId: 'youtube-task', message: '已导入 12 句字幕，工作台正在生成笔记。' };
          }
          if (tabId === 10 && message.type === 'VT_YOUTUBE_RESULT') {
            workbenchMessages.push(message);
            return { ok: true };
          }
          throw new Error('unexpected message target');
        },
        async remove(tabId) { removedTabs.push(tabId); tabs.delete(tabId); },
        onUpdated: { addListener() {} },
        onRemoved: { addListener() {} },
      },
      alarms: {
        create() {},
        async clear() {},
        onAlarm: { addListener() {} },
      },
      runtime: { onMessage: { addListener() {} } },
      action: {
        async setBadgeText({ text }) { badges.push(text); },
        async setBadgeBackgroundColor() {},
      },
      scripting: { executeScript: async () => [] },
    },
    __VT_TEST__: {},
  };
  loadScript('background.js', context);
  const background = context.__VT_TEST__.background;

  const started = await background.startYouTubeImport(
    { url: 'https://youtu.be/abc123XYZ90?t=20', jobId: 'youtube-job-1' },
    { tab: tabs.get(10) },
  );
  assert.equal(started.ok, true);
  assert.equal(tabs.get(20).url, 'https://www.youtube.com/watch?v=abc123XYZ90');

  await background.maybeStartYouTubeExtraction(20);
  assert.equal(workbenchMessages.length, 1);
  assert.equal(workbenchMessages[0].jobId, 'youtube-job-1');
  assert.equal(workbenchMessages[0].result.taskId, 'youtube-task');
  assert.deepEqual(removedTabs, [20]);
  assert.equal(session['youtubePending:20'], undefined);

  context.chrome.runtime.id = 'test-extension';
  context.chrome.runtime.getURL = (file) => `chrome-extension://test-extension/${file}`;
  const popupSender = {
    id: 'test-extension',
    url: 'chrome-extension://test-extension/popup.html',
  };
  const popupStarted = await background.startYouTubeImport(
    { url: 'https://www.youtube.com/shorts/abc123XYZ90', jobId: 'youtube-popup-1' },
    popupSender,
  );
  assert.equal(popupStarted.ok, true);
  assert.equal((await background.getPopupImportState()).state, 'waiting');
  assert.equal(tabs.get(20).url, 'https://www.youtube.com/watch?v=abc123XYZ90');

  await background.maybeStartYouTubeExtraction(20);
  const popupState = await background.getPopupImportState();
  assert.equal(popupState.state, 'success');
  assert.equal(popupState.taskId, 'youtube-task');
  assert.equal(workbenchMessages.length, 1, 'popup results never leak into a workbench content script');
  assert.deepEqual(removedTabs, [20, 20]);
  assert.deepEqual(badges, ['…', '✓']);

  const rejected = await background.startYouTubeImport(
    { url: 'https://youtu.be/abc123XYZ90', jobId: 'youtube-popup-2' },
    { id: 'test-extension', url: 'chrome-extension://test-extension/options.html' },
  );
  assert.equal(rejected.ok, false, 'other extension pages cannot impersonate the popup entry');

  const douyinStarted = await background.startDouyinImport(
    { url: 'https://v.douyin.com/AbCdE12/', jobId: 'douyin-popup-1' },
    popupSender,
  );
  assert.equal(douyinStarted.ok, true);
  assert.equal(tabs.get(20).url, 'https://v.douyin.com/AbCdE12/');
  const douyinState = await background.getPopupImportState();
  assert.equal(douyinState.platform, 'douyin');
  assert.equal(douyinState.state, 'waiting');
  assert.equal(session['douyinPending:20'].launchSource, 'popup');
  assert.equal(session['douyinPending:20'].workbenchTabId, null);

  const busy = await background.startYouTubeImport(
    { url: 'https://youtu.be/abc123XYZ90', jobId: 'youtube-popup-3' },
    popupSender,
  );
  assert.equal(busy.ok, false);
  assert.equal((await background.getPopupImportState()).jobId, 'douyin-popup-1', 'a busy rejection cannot overwrite the active job');
});

test('popup Bilibili import creates a workbench URL task without opening another platform tab', async () => {
  const session = {};
  const fetchCalls = [];
  let responseBody = { id: 'bilibili-task' };
  const context = {
    URL,
    Promise,
    Set,
    JSON,
    Date,
    setTimeout,
    clearTimeout,
    fetch: async (url, options) => {
      fetchCalls.push({ url, options });
      return { ok: true, status: 202, json: async () => responseBody };
    },
    chrome: {
      storage: {
        local: {
          get: async () => ({ workbenchBase: 'http://127.0.0.1:8765', importToken: 'test-token' }),
          set: async () => {},
          remove: async () => {},
        },
        session: {
          async get(key) { return { [key]: session[key] }; },
          async set(values) { Object.assign(session, values); },
          async remove(key) { delete session[key]; },
        },
        onChanged: { addListener() {} },
      },
      tabs: {
        create: async () => { throw new Error('Bilibili must not open a temporary platform tab'); },
        onUpdated: { addListener() {} },
        onRemoved: { addListener() {} },
      },
      alarms: { onAlarm: { addListener() {} } },
      runtime: {
        id: 'test-extension',
        getURL: (file) => `chrome-extension://test-extension/${file}`,
        onMessage: { addListener() {} },
      },
      action: { async setBadgeText() {}, async setBadgeBackgroundColor() {} },
      scripting: { executeScript: async () => [] },
    },
    __VT_TEST__: {},
  };
  loadScript('background.js', context);
  const result = await context.__VT_TEST__.background.startBilibiliImport(
    { url: 'https://www.bilibili.com/video/BV1DAgS6SEga/?p=2', jobId: 'bilibili-popup-1' },
    { id: 'test-extension', url: 'chrome-extension://test-extension/popup.html' },
  );

  assert.equal(result.ok, true);
  assert.equal(result.taskId, 'bilibili-task');
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, 'http://127.0.0.1:8765/api/tasks/url');
  assert.equal(fetchCalls[0].options.headers['X-Import-Token'], 'test-token');
  assert.equal(JSON.parse(fetchCalls[0].options.body).url, 'https://www.bilibili.com/video/BV1DAgS6SEga/?p=2');
  assert.equal(session.popupImport.platform, 'bilibili');
  assert.equal(session.popupImport.state, 'success');
  assert.equal(session.popupImport.taskId, 'bilibili-task');
  assert.equal(session.popupImport.taskStatus, 'pending');
  assert.equal(session.popupImport.sourceUrl, 'https://www.bilibili.com/video/BV1DAgS6SEga/?p=2');

  const processingBusy = await context.__VT_TEST__.background.startBilibiliImport(
    { url: 'https://www.bilibili.com/video/BV1DAgS6SEga', jobId: 'bilibili-popup-busy' },
    { id: 'test-extension', url: 'chrome-extension://test-extension/popup.html' },
  );
  assert.equal(processingBusy.ok, false);
  assert.equal(processingBusy.code, 'IMPORT_BUSY');
  assert.equal(fetchCalls.length, 1, 'a processing popup task cannot be overwritten');

  session.popupImport.taskStatus = 'success';
  responseBody = null;
  const empty = await context.__VT_TEST__.background.startBilibiliImport(
    { url: 'https://www.bilibili.com/video/BV1DAgS6SEga', jobId: 'bilibili-popup-empty' },
    { id: 'test-extension', url: 'chrome-extension://test-extension/popup.html' },
  );
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'EMPTY_RESPONSE');
  assert.equal(session.popupImport.state, 'error');

  const rejected = await context.__VT_TEST__.background.startBilibiliImport(
    { url: 'https://www.bilibili.com.evil.test/video/BV1DAgS6SEga', jobId: 'bilibili-popup-2' },
    { id: 'test-extension', url: 'chrome-extension://test-extension/popup.html' },
  );
  assert.equal(rejected.ok, false);
  assert.equal(fetchCalls.length, 2, 'a lookalike host never reaches the workbench');
});

test('popup current-video lookup uses server truth without opening a platform tab', async () => {
  const fetchCalls = [];
  const context = {
    URL,
    Promise,
    Set,
    JSON,
    Date,
    setTimeout,
    clearTimeout,
    fetch: async (url, options) => {
      fetchCalls.push({ url, options });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          found: true,
          task: { id: 'existing-task', title: '已有任务', source_type: 'youtube', status: 'success' },
        }),
      };
    },
    chrome: {
      storage: {
        local: {
          get: async () => ({ workbenchBase: 'http://127.0.0.1:8765', importToken: 'test-token' }),
          set: async () => {},
          remove: async () => {},
        },
        session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        onChanged: { addListener() {} },
      },
      tabs: {
        create: async () => { throw new Error('lookup must not open a tab'); },
        onUpdated: { addListener() {} },
        onRemoved: { addListener() {} },
      },
      alarms: { onAlarm: { addListener() {} } },
      runtime: {
        id: 'test-extension',
        getURL: (file) => `chrome-extension://test-extension/${file}`,
        onMessage: { addListener() {} },
      },
      action: { async setBadgeText() {}, async setBadgeBackgroundColor() {} },
      scripting: { executeScript: async () => [] },
    },
    __VT_TEST__: {},
  };
  loadScript('background.js', context);
  const popupSender = { id: 'test-extension', url: 'chrome-extension://test-extension/popup.html' };
  const result = await context.__VT_TEST__.background.lookupPlatformTask({
    platform: 'youtube', url: 'https://youtu.be/iOiHcbwt0Ns?si=tracking',
  }, popupSender);

  assert.equal(result.ok, true);
  assert.equal(result.found, true);
  assert.equal(result.task.id, 'existing-task');
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, 'http://127.0.0.1:8765/api/tasks/lookup');
  assert.equal(fetchCalls[0].options.headers['X-Import-Token'], 'test-token');
  assert.equal(JSON.parse(fetchCalls[0].options.body).url, 'https://www.youtube.com/watch?v=iOiHcbwt0Ns');

  const status = await context.__VT_TEST__.background.getPlatformTaskStatus({
    taskId: 'existing-task',
  }, popupSender);
  assert.equal(status.ok, true);
  assert.equal(status.task.status, 'success');
  assert.equal(fetchCalls.length, 2);
  assert.equal(fetchCalls[1].url, 'http://127.0.0.1:8765/api/tasks/status');
  assert.equal(JSON.parse(fetchCalls[1].options.body).task_id, 'existing-task');

  const rejected = await context.__VT_TEST__.background.lookupPlatformTask({
    platform: 'youtube', url: 'https://youtu.be/iOiHcbwt0Ns',
  }, { id: 'test-extension', url: 'chrome-extension://test-extension/options.html' });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, 'UNTRUSTED_SENDER');
  const rejectedStatus = await context.__VT_TEST__.background.getPlatformTaskStatus(
    { taskId: 'existing-task' },
    { id: 'test-extension', url: 'chrome-extension://test-extension/options.html' },
  );
  assert.equal(rejectedStatus.ok, false);
  assert.equal(rejectedStatus.code, 'UNTRUSTED_SENDER');
});

test('out-of-order and stopped poll responses cannot overwrite current panel state', async () => {
  const pending = [];
  const context = {
    URL,
    Promise,
    JSON,
    setInterval: () => 1,
    clearInterval() {},
    document: emptyDocument(),
    chrome: {
      runtime: {
        sendMessage() {
          const next = deferred();
          pending.push(next);
          return next.promise;
        },
      },
    },
    __VT_TEST__: {},
  };
  loadScript('panel.js', context);
  const panel = context.__VT_TEST__.panel;
  panel.setState({ taskId: 'same-task', notes: '', chapters: [], pollGeneration: 10, pollRequest: 0, pollApplied: 0 });

  const first = panel.poll();
  const second = panel.poll();
  pending[1].resolve({ ok: true, workbenchBase: 'https://workbench.example', data: {
    status: 'processing', stage: 'newer', progress: 80, summary_md: 'new notes', chapters: [],
  } });
  await second;
  pending[0].resolve({ ok: true, workbenchBase: 'https://workbench.example', data: {
    status: 'processing', stage: 'older', progress: 20, summary_md: 'old notes', chapters: [],
  } });
  await first;
  assert.equal(panel.state().notes, 'new notes', 'the older same-task response is discarded by request sequence');

  const stopped = panel.poll();
  panel.stop();
  pending[2].resolve({ ok: true, workbenchBase: 'https://workbench.example', data: {
    status: 'success', progress: 100, summary_md: 'resurrected notes', chapters: [],
  } });
  await stopped;
  assert.equal(panel.state().notes, 'new notes', 'an in-flight response cannot write after polling stops');
});

test('Douyin observer accepts the current object-shaped independent audio URL list', async () => {
  const messages = [];
  const listeners = new Map();
  const audioUrl = 'https://v26-web.douyinvod.com/path/media-audio-und-mp4a/object?sig=test-only';
  const payload = {
    aweme_detail: {
      aweme_id: '7671245307723762979',
      desc: 'Object-shaped audio metadata',
      duration: 155574,
      video: {
        bit_rate_audio: [{
          audio_meta: {
            url_list: {
              main_url: audioUrl,
              backup_url: 'https://v11-weba.douyinvod.com/path/media-audio-und-mp4a/backup',
              fallback_url: 'https://www.douyin.com/aweme/v1/play/?video_id=test-only',
            },
          },
        }],
      },
    },
  };

  function FakeXMLHttpRequest() {}
  FakeXMLHttpRequest.prototype.open = function open() {};
  FakeXMLHttpRequest.prototype.send = function send() {};

  const context = {
    URL,
    Promise,
    Map,
    Set,
    location: {
      href: 'https://www.douyin.com/video/7671245307723762979',
      origin: 'https://www.douyin.com',
      pathname: '/video/7671245307723762979',
    },
    document: { title: 'Douyin test video' },
    XMLHttpRequest: FakeXMLHttpRequest,
    window: {
      fetch: async () => ({ clone: () => ({ json: async () => payload }) }),
      postMessage(message) { messages.push(message); },
      addEventListener(type, listener) { listeners.set(type, listener); },
    },
  };
  loadScript('douyin-inject.js', context);

  await context.window.fetch('https://www.douyin.com/aweme/v1/web/aweme/detail/?aweme_id=test-only');
  await new Promise((resolve) => setImmediate(resolve));

  const captured = messages.find((message) => message.type === 'VT_DOUYIN_MEDIA');
  assert.ok(captured, 'the page observer publishes current Douyin audio metadata');
  assert.equal(captured.payload.videoId, '7671245307723762979');
  assert.equal(captured.payload.duration, 155.574);
  assert.equal(captured.payload.audioUrl, audioUrl, 'main_url is preferred over backup and page fallbacks');
});
