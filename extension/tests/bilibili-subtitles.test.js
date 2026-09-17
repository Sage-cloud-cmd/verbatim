'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
require('../bilibili-subtitles.js');
const logic = globalThis.vtBilibiliSubtitles;
const PAGE = 'https://www.bilibili.com/video/BV1ys411472E?p=2';
const SUB = 'https://aisubtitle.hdslb.com/test.json?sign=fake-only';
const MANUAL = { lan: 'zh-CN', ai_type: 0, subtitle_url: SUB };
const AI = { lan: 'ai-en', ai_type: 0, subtitle_url: `${SUB}&track=ai` };
const ROW = { from: 0.25, to: 2.5, content: ' cloud code \\n  示例 ' };
const EXTENSION = path.resolve(__dirname, '..');

// Runs the serialized MAIN function in a separate realm with no extension globals.
function harness(options = {}) {
  const backend = [], pageCalls = [], injections = [], tabReads = [], stored = {};
  const local = { workbenchBase: 'http://127.0.0.1:8765', importToken: 'test-only' };
  const view = options.view || { aid: 123, title: '测试标题', cid: 11, pages: [{ cid: 11 }, { cid: 22 }] };
  const tracks = options.tracks || [MANUAL, AI];
  const context = {
    URL, Promise, setTimeout, clearTimeout,
    __VT_TEST__: {},
    async fetch(url, request) {
      backend.push({ url, payload: JSON.parse(request.body) });
      if (options.changeCredentials) local.importToken = 'changed-test-only';
      if (options.importThrows && url.endsWith('/transcript-import')) throw new Error('network failure');
      const status = url.endsWith('/transcript-import') ? options.importStatus || 202 : 202;
      return { ok: status < 400, status, async json() { return { id: 'test-task', status: 'pending' }; } };
    },
    chrome: {
      runtime: { id: 'test-extension', getURL: file => `chrome-extension://test-extension/${file}`, onMessage: { addListener() {} } },
      storage: {
        local: { async get() { return { ...local }; }, async set(value) { Object.assign(stored, value); } },
        session: { async get(key) { return { [key]: stored[key] }; }, async set(value) { Object.assign(stored, value); } },
        onChanged: { addListener() {} },
      },
      tabs: {
        async get(id) {
          tabReads.push(id);
          assert.equal(id, 7);
          if (options.closed) throw new Error('closed');
          return { id, url: options.tabUrl === undefined ? PAGE : options.tabUrl };
        },
        onUpdated: { addListener() {} }, onRemoved: { addListener() {} },
      },
      alarms: { onAlarm: { addListener() {} } },
      scripting: {
        async executeScript(details) {
          injections.push(details);
          assert.equal(details.target.tabId, 7);
          assert.equal(details.world, 'MAIN');
          if (options.injectThrows) throw new Error('permission denied');
          const page = vm.createContext({
            URL, AbortController, setTimeout, clearTimeout,
            location: { href: options.pageUrl || PAGE },
            async fetch(url, request) {
              pageCalls.push({ url, request });
              let data;
              if (url.includes('/x/web-interface/view')) data = { code: 0, data: view };
              else if (url.includes('/x/player/')) {
                if (options.wbiFails && url.includes('/wbi/')) return { ok: false };
                data = { code: 0, data: { subtitle: { subtitles: tracks } } };
              } else {
                if (options.subtitleFails) throw new Error('signed-address-must-not-leak');
                data = { body: options.emptyAll || (options.emptyManual && url === SUB) ? [{ from: 0, to: 1, content: '  ' }] : [ROW] };
              }
              return { ok: true, async text() { return options.badJson ? '{' : JSON.stringify(data); } };
            },
            args: structuredClone(details.args),
          });
          const result = await vm.runInContext(`(${details.func.toString()})(...args)`, page);
          return [{ frameId: 0, result: structuredClone(result) }];
        },
      },
    },
  };
  vm.createContext(context);
  context.importScripts = file => vm.runInContext(fs.readFileSync(path.join(EXTENSION, file), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(EXTENSION, 'background.js'), 'utf8'), context);
  return {
    backend, pageCalls, injections, tabReads, stored,
    start(message = {}, sender = { id: 'test-extension', url: 'chrome-extension://test-extension/popup.html' }) {
      return context.__VT_TEST__.background.startBilibiliImport({ url: PAGE, jobId: 'bili-test-job', entry: 'current', tabId: 7, ...message }, sender);
    },
  };
}

test('resolveCid uses the selected part and rejects absent or invalid pages', () => {
  assert.equal(logic.resolveCid([{ cid: 11 }, { cid: 22 }], 2), 22);
  for (const p of [0, -1, 3, 1.5, '2', NaN]) assert.equal(logic.resolveCid([{ cid: 11 }, { cid: 22 }], p), null);
  for (const pages of [null, {}, [{ cid: '11' }], [{ cid: -1 }]]) assert.equal(logic.resolveCid(pages, 1), null);
});

test('track ranking excludes translations and missing URLs', () => {
  const english = { ...MANUAL, lan: 'en' };
  assert.equal(logic.chooseTrack([english, AI, MANUAL]), MANUAL);
  assert.equal(logic.chooseTrack([english, AI]), AI);
  assert.equal(logic.chooseTrack([english]), english);
  assert.equal(logic.chooseTrack([{ ...MANUAL, ai_type: 1 }, english]), english);
  assert.equal(logic.chooseTrack([{ ...AI, ai_type: 1 }]), null);
  assert.equal(logic.chooseTrack([{ ...MANUAL, subtitle_url: '' }, AI]), AI);
  assert.equal(logic.subtitleOrigin(AI), 'ai');
  assert.equal(logic.subtitleOrigin(MANUAL), 'manual');
});

test('segments normalize whitespace, discard bad rows, clamp end and cap count', () => {
  const bad = [null, 'text', { ...ROW, content: ' \\n \n ' }, { ...ROW, content: {} },
    { ...ROW, from: '0' }, { ...ROW, from: NaN }, { ...ROW, to: Infinity },
    { ...ROW, from: -1 }, { ...ROW, to: -1 }, { ...ROW, from: 172801 },
    { ...ROW, to: 172801 }, { ...ROW, content: 'x'.repeat(5001) }];
  assert.deepEqual(logic.toSegments([ROW, ...bad, { from: 4, to: 3, content: '尾句' }]), [
    { start: 0.25, end: 2.5, text: 'cloud code 示例' }, { start: 4, end: 4, text: '尾句' },
  ]);
  assert.equal(logic.toSegments(Array(20001).fill(ROW)).length, 20000);
  assert.deepEqual(logic.toSegments({}), []);
});

test('page-origin URLs and oversized inputs are rejected before use', () => {
  for (const subtitle_url of ['https://evil.test/file', 'https://hdslb.com.evil.test/file', 'http://aisubtitle.hdslb.com/file', 'https://user@aisubtitle.hdslb.com/file', `${SUB}&padding=${'x'.repeat(12001)}`]) {
    assert.equal(logic.chooseTrack([{ ...MANUAL, subtitle_url }]), null);
  }
  assert.equal(logic.subtitleUrl('//aisubtitle.hdslb.com/file'), 'https://aisubtitle.hdslb.com/file');
  assert.equal(logic.chooseTrack(Array(101).fill(MANUAL)), null);
  assert.equal(logic.chooseTrack([{ ...MANUAL, lan: {} }]), null);
  assert.equal(logic.chooseTrack([{ ...AI, ai_type: '0' }]), null);
  assert.deepEqual(logic.toSegments(Array(50001).fill(ROW)), []);
  assert.deepEqual(logic.toSegments(Array(801).fill({ ...ROW, content: 'x'.repeat(5000) })), []);
});

test('current-page import uses P2, canonical URL, manual origin and no signed URL outside page requests', async () => {
  const h = harness();
  const result = await h.start({ url: `${PAGE}&tracking=ignored` });
  assert.equal(result.ok, true);
  assert.equal(result.message, '已读取 B 站字幕（1 句），工作台正在整理');
  assert.deepEqual(h.backend, [{ url: 'http://127.0.0.1:8765/api/tasks/transcript-import', payload: {
    url: PAGE, title: '测试标题', segments: [{ start: 0.25, end: 2.5, text: 'cloud code 示例' }], language: 'auto', subtitle_origin: 'manual',
  } }]);
  assert.equal(new URL(h.pageCalls[1].url).searchParams.get('cid'), '22');
  assert.equal(new URL(h.pageCalls[1].url).searchParams.get('aid'), '123');
  assert.equal(new URL(h.pageCalls[0].url).searchParams.get('bvid'), 'BV1ys411472E');
  const apiCalls = h.pageCalls.filter(call => call.url.startsWith('https://api.bilibili.com/'));
  const fileCalls = h.pageCalls.filter(call => !call.url.startsWith('https://api.bilibili.com/'));
  assert.ok(apiCalls.length && apiCalls.every(call => call.request.credentials === 'include'));
  assert.ok(fileCalls.length && fileCalls.every(call => call.request.credentials === 'omit'));
  assert.equal(JSON.stringify([result, h.stored, h.backend]).includes('fake-only'), false);
});

test('empty manual track tries original-language AI; player API falls back on failure', async () => {
  const h = harness({ emptyManual: true, wbiFails: true });
  await h.start();
  assert.equal(h.backend[0].payload.subtitle_origin, 'ai');
  assert.equal(h.pageCalls.filter(call => call.url.includes('/x/player/')).length, 2);
  assert.equal(h.pageCalls.filter(call => call.url.startsWith('https://aisubtitle.')).length, 2);
});

for (const options of [
  { emptyAll: true }, { tracks: [] }, { subtitleFails: true }, { injectThrows: true }, { badJson: true },
  { view: { aid: '123', title: 'title', pages: [{ cid: 11 }, { cid: 22 }] } },
  { view: { aid: 123, title: {}, pages: [{ cid: 11 }, { cid: 22 }] } },
  { view: { aid: 123, title: 'x'.repeat(501), pages: [{ cid: 11 }, { cid: 22 }] } },
  { view: { aid: 123, title: 'title', cid: 11, pages: [] } },
  { pageUrl: PAGE.replace('p=2', 'p=1') },
]) test(`unreadable subtitles silently use URL import: ${Object.keys(options)[0]} ${JSON.stringify(options).length}`, async () => {
  const h = harness(options);
  const result = await h.start();
  assert.equal(result.ok, true);
  assert.equal(h.backend.length, 1);
  assert.ok(h.backend[0].url.endsWith('/api/tasks/url'));
  assert.equal(result.message, 'B 站任务已创建，工作台正在解析字幕或音频。');
  assert.equal(JSON.stringify(h.stored).includes('signed-address'), false);
});

for (const importStatus of [400, 401, 403, 422, 429, 500]) test(`HTTP ${importStatus} silently falls back to URL import`, async () => {
  const h = harness({ importStatus });
  assert.equal((await h.start()).ok, true);
  assert.deepEqual(h.backend.map(call => new URL(call.url).pathname), ['/api/tasks/transcript-import', '/api/tasks/url']);
});

test('import network failure falls back and credential changes never submit again', async () => {
  const h = harness({ importThrows: true });
  assert.equal((await h.start()).ok, true);
  assert.equal(h.backend.length, 2);
  const changed = harness({ changeCredentials: true });
  assert.equal((await changed.start()).code, 'CREDENTIAL_CHANGED');
  assert.equal(changed.backend.length, 1);
  assert.equal(changed.stored.popupImport.state, 'error');
});

for (const options of [{ tabUrl: PAGE.replace('p=2', 'p=1') }, { tabUrl: PAGE.replace('BV1ys411472E', 'BV1kX546QEjG') }, { tabUrl: null }, { closed: true }]) {
  test(`mismatched or inaccessible source tab never receives an injection: ${JSON.stringify(options)}`, async () => {
    const h = harness(options);
    assert.equal((await h.start()).ok, true);
    assert.equal(h.injections.length, 0);
    assert.ok(h.backend[0].url.endsWith('/api/tasks/url'));
  });
}

test('pasted links, workbench launches and invalid tab IDs skip injection', async () => {
  for (const tabId of [undefined, 0, -1, 1.5, '7']) {
    const h = harness();
    await h.start({ tabId });
    assert.equal(h.tabReads.length, 0);
    assert.equal(h.injections.length, 0);
    assert.ok(h.backend[0].url.endsWith('/api/tasks/url'));
  }
  const pasted = harness();
  await pasted.start({ entry: 'link' });
  assert.equal(pasted.injections.length, 0);
  const workbench = harness();
  await workbench.start({}, { tab: { id: 99, url: 'http://127.0.0.1:8765/' } });
  assert.equal(workbench.injections.length, 0);
});
