'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const EXTENSION = path.resolve(__dirname, '..');

function node(id = '') {
  const listeners = {};
  const classes = new Set();
  return {
    id,
    textContent: '',
    className: '',
    hidden: false,
    disabled: false,
    value: '',
    placeholder: '',
    dataset: {},
    style: {},
    listeners,
    classList: {
      add(...names) { names.forEach((name) => classes.add(name)); },
      remove(...names) { names.forEach((name) => classes.delete(name)); },
      toggle(name, force) { if (force) classes.add(name); else classes.delete(name); },
      contains(name) { return classes.has(name); },
    },
    addEventListener(type, listener) { listeners[type] = listener; },
    setAttribute(name, value) { this[name] = String(value); },
    focus() {},
  };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

test('popup keeps task locked until transcription and AI notes are complete', async () => {
  const ids = [
    'start-link', 'import-current', 'page-status', 'job-result', 'job-title', 'job-status',
    'open-task', 'current-progress', 'current-progress-fill', 'job-progress', 'job-progress-fill',
    'current-import', 'method-divider', 'current-mark', 'current-kicker', 'current-title',
    'link-input', 'link-form', 'link-status', 'connection-state', 'open-workbench', 'settings',
  ];
  const nodes = Object.fromEntries(ids.map((id) => [`#${id}`, node(id)]));
  nodes['.popup'] = node('popup');
  const intervals = new Map();
  const openedTabs = [];
  let intervalId = 0;
  let task = {
    id: 'task-processing', status: 'processing', progress: 63,
    stage: '生成 AI 笔记', source_type: 'youtube',
  };
  const context = {
    URL,
    Promise,
    Math,
    Date,
    crypto: { randomUUID: () => 'test-job-id' },
    document: { querySelector: (selector) => nodes[selector] || null },
    setInterval(callback) { intervalId += 1; intervals.set(intervalId, callback); return intervalId; },
    clearInterval(id) { intervals.delete(id); },
    chrome: {
      runtime: {
        async sendMessage(message) {
          if (message.type === 'VT_POPUP_CONNECTION') return { ok: true, configured: true };
          if (message.type === 'VT_POPUP_STATE') return { ok: true, state: null };
          if (message.type === 'VT_TASK_LOOKUP') {
            return { ok: true, found: true, task: { ...task }, workbenchBase: 'http://127.0.0.1:8765' };
          }
          if (message.type === 'VT_TASK_STATUS') {
            return { ok: true, task: { ...task }, workbenchBase: 'http://127.0.0.1:8765' };
          }
          throw new Error(`unexpected message ${message.type}`);
        },
        openOptionsPage() {},
      },
      tabs: {
        async query() {
          return [{ id: 9, url: 'https://www.youtube.com/watch?v=iOiHcbwt0Ns', title: '测试视频 - YouTube' }];
        },
        create(options) { openedTabs.push(options.url); },
        async sendMessage() { return { ok: true }; },
      },
      storage: { local: { async get() { return { workbenchBase: 'http://127.0.0.1:8765' }; } } },
    },
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(EXTENSION, 'popup-platforms.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(EXTENSION, 'popup.js'), 'utf8'), context);
  await flush();
  await flush();

  assert.equal(nodes['#import-current'].disabled, true);
  assert.equal(nodes['#import-current'].textContent, '正在处理 63%');
  assert.match(nodes['#page-status'].textContent, /生成 AI 笔记/);
  assert.match(nodes['#page-status'].textContent, /全部完成后才可进入详情页/);
  assert.equal(nodes['#current-progress'].hidden, false);
  assert.deepEqual(openedTabs, []);

  task = { ...task, status: 'success', progress: 100, stage: '完成' };
  for (const callback of [...intervals.values()]) callback();
  await flush();
  await flush();

  assert.equal(nodes['#import-current'].disabled, false);
  assert.equal(nodes['#import-current'].textContent, '查看 YouTube 任务');
  assert.match(nodes['#page-status'].textContent, /AI 笔记已经完成/);
  assert.equal(nodes['#current-progress'].hidden, true);
  nodes['#import-current'].listeners.click();
  assert.deepEqual(openedTabs, ['http://127.0.0.1:8765/tasks/task-processing']);
});

test('popup pins the source tab only for current-page Bilibili messages', async () => {
  const nodes = new Map();
  const sent = [];
  const context = {
    URL, Promise, Math, Date,
    crypto: { randomUUID: () => 'bili-popup-test' },
    document: { querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, node(selector));
      return nodes.get(selector);
    } },
    setInterval() { return 1; }, clearInterval() {},
    chrome: {
      runtime: {
        async sendMessage(message) {
          sent.push(message);
          if (message.type === 'VT_POPUP_CONNECTION') return { ok: true, configured: true };
          if (message.type === 'VT_POPUP_STATE') return { ok: true, state: null };
          if (message.type === 'VT_TASK_LOOKUP') return { ok: true, found: false };
          return { ok: true, message: 'started' };
        },
        openOptionsPage() {},
      },
      tabs: { async query() { return [{ id: 7, url: 'https://www.bilibili.com/video/BV1ys411472E?p=2' }]; } },
      storage: { local: { async get() { return { workbenchBase: 'http://127.0.0.1:8765' }; } } },
    },
  };
  vm.createContext(context);
  for (const file of ['popup-platforms.js', 'popup.js']) {
    vm.runInContext(fs.readFileSync(path.join(EXTENSION, file), 'utf8'), context);
  }
  await flush();
  await nodes.get('#import-current').listeners.click();
  const bili = sent.find(message => message.type === 'VT_BILIBILI_START');
  assert.equal(bili.tabId, 7);
  assert.equal(bili.entry, 'current');
  assert.equal(bili.url, 'https://www.bilibili.com/video/BV1ys411472E?p=2');
  for (const [platform, source] of [['bilibili', 'link'], ['youtube', 'current'], ['douyin', 'current'], ['xiaoe', 'current']]) {
    sent.length = 0;
    await vm.runInContext(`startBackgroundImport('${platform}', 'https://example.test/', '${source}')`, context);
    const message = sent.find(item => item.type.endsWith('_START'));
    assert.equal(Object.hasOwn(message, 'tabId'), false);
  }
});
