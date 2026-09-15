'use strict';

// 「刷新页面后还得重新连一次」是用户报的真实体验问题。连接状态本身存在
// chrome.storage.local 里,页面每次加载靠 pair.js 问一次 VT_PAIR_STATUS 拿回来——
// 这条回路断在任何一环,工作台都会在扩展其实已经配好的情况下显示「未连接」,
// 而用户唯一能做的就是再点一次「一键连接」。
//
// 用真实的 background.js / pair.js 在 VM 里跑完整回路,这样回归能被钉住。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const EXTENSION = path.resolve(__dirname, '..');

function loadScript(file, context) {
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(EXTENSION, file), 'utf8'), context, { filename: file });
}

/** 装一个只带 storage 的后台环境,返回它注册的 onMessage 监听器。 */
function loadBackground(initial = {}) {
  const store = { ...initial };
  let listener = null;
  const context = {
    URL,
    Promise,
    Set,
    Map,
    JSON,
    Math,
    Date,
    String,
    Boolean,
    Number,
    setTimeout,
    clearTimeout,
    console,
    fetch: async () => { throw new Error('这条用例不该出网'); },
    chrome: {
      storage: {
        local: {
          async get(defaults) {
            const out = { ...defaults };
            for (const key of Object.keys(defaults)) {
              if (key in store) out[key] = store[key];
            }
            return out;
          },
          async set(values) { Object.assign(store, values); },
        },
      },
      runtime: { onMessage: { addListener(fn) { listener = fn; } } },
      scripting: { executeScript: async () => [] },
    },
    __VT_TEST__: {},
  };
  loadScript('background.js', context);
  assert.ok(listener, 'background.js 必须同步注册 onMessage：异步注册会丢掉唤醒服务工作线程的那条消息');
  const send = (message) => new Promise((resolve) => {
    const kept = listener(message, {}, resolve);
    assert.equal(kept, true, `${message.type} 必须返回 true 保持消息通道，否则回调永远收不到结果`);
  });
  return { send, store };
}

test('配对写进 storage 之后，下一次页面加载问状态必须答「已配对」', async () => {
  const { send, store } = loadBackground();

  const paired = await send({ type: 'VT_PAIR', base: 'https://vt.example', token: 'tok-1' });
  // 跨 VM realm 的对象与宿主原型不同源，逐字段断言而不是 deepEqual。
  assert.equal(paired.ok, true);
  assert.equal(store.importToken, 'tok-1');

  // 刷新页面 = 同一个 origin 再问一次。这一步答 false,用户看到的就是「未连接」。
  const status = await send({ type: 'VT_PAIR_STATUS', base: 'https://vt.example' });
  assert.equal(status.paired, true, '配对信息还在 storage 里，却答「没配过」——刷新一次就白连一次');
});

test('带路径或末尾斜杠的地址与 origin 视为同一个站点', async () => {
  // 页面发的是 location.origin,而扩展设置页里用户可能填了带路径的地址。
  const { send } = loadBackground({ workbenchBase: 'https://vt.example/', importToken: 'tok-1' });
  assert.equal((await send({ type: 'VT_PAIR_STATUS', base: 'https://vt.example' })).paired, true);
});

test('换了站点就不算配对：令牌不跨站点复用', async () => {
  const { send } = loadBackground({ workbenchBase: 'https://other.example', importToken: 'tok-1' });
  assert.equal((await send({ type: 'VT_PAIR_STATUS', base: 'https://vt.example' })).paired, false);
});

test('没有令牌就不算配对', async () => {
  const { send } = loadBackground({ workbenchBase: 'https://vt.example', importToken: '   ' });
  assert.equal((await send({ type: 'VT_PAIR_STATUS', base: 'https://vt.example' })).paired, false);
});

test('pair.js 在页面加载时把状态如实报给工作台', async () => {
  const posted = [];
  const context = {
    Boolean,
    String,
    JSON,
    console,
    location: { origin: 'https://vt.example' },
    window: {
      addEventListener() {},
      postMessage(data, targetOrigin) { posted.push({ data, targetOrigin }); },
    },
    chrome: {
      runtime: {
        onMessage: { addListener() {} },
        sendMessage(message, callback) {
          assert.equal(message.type, 'VT_PAIR_STATUS');
          assert.equal(message.base, 'https://vt.example', '必须按当前站点问，不能问默认站点');
          callback({ paired: true });
        },
      },
    },
  };
  loadScript('pair.js', context);

  const present = posted.find((entry) => entry.data.type === 'VT_EXTENSION_PRESENT');
  assert.ok(present, '页面加载后必须上报一次「扩展在」，否则工作台只能显示「未安装」');
  assert.equal(present.data.paired, true, '已配对却报 false，用户每次刷新都得重连一次');
  // 令牌**不允许**出现在这条消息里：页面主世界拿不到令牌是这套设计的前提。
  assert.equal(JSON.stringify(present.data).includes('token'), false);
  assert.equal(present.targetOrigin, 'https://vt.example', 'targetOrigin 不许用 *');
});

test('页面可以随时再问一次状态，不必重新配对', () => {
  // 主动上报只在 document_idle 发生一次。页面错过那一下（监听器还没挂上、
  // 扩展是在页面之后才重新加载的），旧版就再没有第二次机会，用户只能再点
  // 一次「一键连接」——这正是用户报的「刷新后还得重连」。
  const posted = [];
  let pageListener = null;
  let asked = 0;
  const context = {
    Boolean,
    String,
    JSON,
    console,
    location: { origin: 'https://vt.example' },
    window: {
      addEventListener(type, listener) { if (type === 'message') pageListener = listener; },
      postMessage(data, targetOrigin) { posted.push({ data, targetOrigin }); },
    },
    chrome: {
      runtime: {
        onMessage: { addListener() {} },
        sendMessage(message, callback) {
          if (message.type === 'VT_PAIR_STATUS') { asked += 1; callback({ paired: true }); }
        },
      },
    },
  };
  loadScript('pair.js', context);
  assert.equal(asked, 1, '加载时先主动报一次');

  const fake = { source: context.window, data: { type: 'VT_EXTENSION_PING' } };
  pageListener(fake);
  assert.equal(asked, 2, '页面 ping 一次就要重新校准一次');
  assert.equal(posted.filter((e) => e.data.type === 'VT_EXTENSION_PRESENT').length, 2);
});

test('ping 只认同页面来源：别的窗口问不出状态', () => {
  let pageListener = null;
  let asked = 0;
  const context = {
    Boolean,
    String,
    JSON,
    console,
    location: { origin: 'https://vt.example' },
    window: {
      addEventListener(type, listener) { if (type === 'message') pageListener = listener; },
      postMessage() {},
    },
    chrome: {
      runtime: {
        onMessage: { addListener() {} },
        sendMessage(message, callback) {
          if (message.type === 'VT_PAIR_STATUS') { asked += 1; callback({ paired: true }); }
        },
      },
    },
  };
  loadScript('pair.js', context);
  asked = 0;
  pageListener({ source: { other: true }, data: { type: 'VT_EXTENSION_PING' } });
  assert.equal(asked, 0, '来源不是本页就不该回应——否则任何嵌入方都能探测连接状态');
});
