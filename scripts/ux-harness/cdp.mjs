#!/usr/bin/env node
// CDP 封装 —— 用 Node 24 内置的 WebSocket / fetch 直连 headless Chrome，不装任何依赖。
//
// 用法（作为 ES module 被别的验证脚本 import）：
//
//   import { Chrome } from "./cdp.mjs";
//   const chrome = await Chrome.launch({ name: "owner", width: 1440, height: 900 });
//   await chrome.goto("http://127.0.0.1:8814/next/login");
//   await chrome.type("#auth-email", "owner@example.test");
//   await chrome.type("#auth-password", "probe-pass-12345");
//   await chrome.click('button[type="submit"]');
//   await chrome.shot("/tmp/x.png");
//   await chrome.close();
//
// 默认每个 Chrome.launch() 起一个独立的 headless 实例（各自的
// --remote-debugging-port 和 --user-data-dir），互不干扰，可以并发跑多个
// "浏览器身份"（比如 owner 一个、会员一个）。
//
// 只连"一个页面"：launch() 内部用 Chrome 的 HTTP 端点 /json/new 直接开一个
//新标签页并拿到它的 webSocketDebuggerUrl，之后所有操作都在这一个页面的
// CDP 会话上做（Page/Runtime/Network/Input/Emulation 域），没有走
// Target.attachToTarget 的多目标 flatten 模式——用不上，也没必要引入那份
// 复杂度。
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { mkdirSync, writeFileSync } from "node:fs";

const DEFAULT_CHROME_BIN =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function randomPort() {
  return 9300 + Math.floor(Math.random() * 5000);
}

async function waitFor(fn, { timeoutMs = 15000, intervalMs = 100, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const ok = await fn();
      if (ok) return true;
    } catch (err) {
      lastErr = err;
    }
    await delay(intervalMs);
  }
  const suffix = lastErr ? `（最后一次错误：${lastErr.message}）` : "";
  throw new Error(`等待超时：${label}${suffix}`);
}

export class Chrome {
  constructor({ proc, port, userDataDir }) {
    this.proc = proc;
    this.port = port;
    this.userDataDir = userDataDir;
    this._nextId = 1;
    this._pending = new Map();
    this._consoleErrors = [];
    this._requests = [];
    this._ownedContextId = null;
  }

  /**
   * 启动一个 headless Chrome 实例并打开一个空白页。
   *
   * @param {object} opts
   * @param {string} [opts.name] - 用来生成 user-data-dir 的名字（同一个 name 复用同一份用户数据目录）。
   * @param {string} [opts.chromeBin] - Chrome 可执行文件路径。
   * @param {number} [opts.port] - 调试端口，默认随机挑一个。
   * @param {string} [opts.userDataDir] - 用户数据目录，默认 harness/chrome-<name>。
   * @param {number} [opts.width]
   * @param {number} [opts.height]
   * @param {string[]} [opts.extraArgs] - 额外的 Chrome 启动参数，例如录音场景要的
   *   ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"]。
   */
  static async launch({
    name = "session",
    chromeBin = DEFAULT_CHROME_BIN,
    port = randomPort(),
    userDataDir,
    width = 1440,
    height = 900,
    extraArgs = [],
  } = {}) {
    if (process.env.CDP_PORT) {
      return Chrome.connect({ port: Number(process.env.CDP_PORT), width, height });
    }
    const dir = userDataDir || new URL(`./chrome-${name}`, import.meta.url).pathname;
    mkdirSync(dir, { recursive: true });
    const args = [
      "--headless=new",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${dir}`,
      `--window-size=${width},${height}`,
      "--no-first-run",
      "--disable-gpu",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      ...extraArgs,
    ];
    const proc = spawn(chromeBin, args, { stdio: ["ignore", "pipe", "pipe"], detached: true });
    const chrome = new Chrome({ proc, port, userDataDir: dir });
    // 保留启动输出；进程提前退出时立即报错，不把真实原因藏在就绪超时后面。
    let output = "";
    const capture = (chunk) => { output = (output + chunk.toString()).slice(-65536); };
    proc.stdout.on("data", capture);
    proc.stderr.on("data", capture);
    let failure;
    proc.once("error", (err) => { failure = err; });
    proc.once("exit", (code, signal) => {
      failure = new Error(`Chrome 提前退出：code=${code}, signal=${signal}`);
    });
    try {
      const deadline = Date.now() + 60000;
      let lastErr;
      while (true) {
        if (failure) throw failure;
        if (Date.now() >= deadline) {
          throw new Error(`等待超时：chrome 在端口 ${port} 就绪（${lastErr?.message || "无响应"}）`);
        }
        try {
          const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
            signal: AbortSignal.timeout(1000),
          });
          if (res.ok) break;
        } catch (err) { lastErr = err; }
        await delay(100);
      }
      if (failure) throw failure;
      await chrome._openPage();
      proc.unref();
      proc.stdout.unref();
      proc.stderr.unref();
      return chrome;
    } catch (err) {
      await chrome.close();
      throw new Error(`${err.message}\nChrome stdout/stderr（最多末尾 64 KiB）：\n${output || "（无输出）"}`, { cause: err });
    }
  }

  /** 附着本机外部 Chrome；close() 只断开本会话，不终止外部进程或关闭其页面。 */
  static async connect({ port, width = 1440, height = 900 } = {}) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("CDP port 必须是 1..65535 的整数");
    }
    const chrome = new Chrome({ port });
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw new Error(`CDP version：HTTP ${res.status}`);
      const browser = new Chrome({ port });
      try {
        await browser._connectSocket((await res.json()).webSocketDebuggerUrl);
        // 隔离不同探针身份，避免共享 Chrome 中的登录状态互相污染。
        const { browserContextId } = await browser.send("Target.createBrowserContext");
        // 记下来给 close() 回收。不回收的话，每跑一个探针就在共享 Chrome 里
        // 留下一个还在轮询、还开着 video 的详情页；跑够久 Chrome 就会
        // CPU 打满、调试端口失去响应（2026-09-08 的 D 批就是这么卡死的）。
        chrome._ownedContextId = browserContextId;
        const { targetId } = await browser.send("Target.createTarget", {
          url: "about:blank", browserContextId,
        });
        const pages = await fetch(`http://127.0.0.1:${port}/json/list`, {
          signal: AbortSignal.timeout(10000),
        });
        if (!pages.ok) throw new Error(`CDP list：HTTP ${pages.status}`);
        const tab = (await pages.json()).find((item) => item.id === targetId);
        if (!tab) throw new Error("CDP 未找到新页面");
        await chrome._openPage(tab);
      } finally {
        await browser.close();
      }
      await chrome.viewport(width, height);
      return chrome;
    } catch (err) {
      await chrome.close();
      throw new Error(`无法附着 Chrome 调试端口 ${port}：${err.message}`, { cause: err });
    }
  }

  async _openPage(tab) {
    // 较新的 Chrome 只认 PUT（GET 会被拒绝并返回一行纯文本提示，不是 JSON）。
    if (!tab) {
      const res = await fetch(`http://127.0.0.1:${this.port}/json/new?about:blank`, { method: "PUT", signal: AbortSignal.timeout(10000) });
      if (!res.ok) throw new Error(`CDP 创建页面失败：HTTP ${res.status}`);
      tab = await res.json();
    }
    this.targetId = tab.id;
    await this._connectSocket(tab.webSocketDebuggerUrl);
    await this.send("Page.enable");
    await this.send("Runtime.enable");
    // 保留请求 body，供探针核验 PATCH 等请求。
    await this.send("Network.enable", { maxPostDataSize: 65536 });
    await this.send("Log.enable");
  }

  async _connectSocket(url) {
    this.wsUrl = url;
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP websocket 连接超时")), 10000);
      this.ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      this.ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("CDP websocket 连接失败")); }, {
        once: true,
      });
    });
    this.ws.addEventListener("message", (ev) => this._onMessage(ev));
  }

  _onMessage(ev) {
    let msg;
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.id !== undefined) {
      const pending = this._pending.get(msg.id);
      if (pending) {
        this._pending.delete(msg.id);
        if (msg.error) pending.reject(new Error(`CDP ${pending.method}: ${JSON.stringify(msg.error)}`));
        else pending.resolve(msg.result);
      }
      return;
    }
    if (msg.method === "Network.requestWillBeSent") {
      const req = msg.params.request;
      this._requests.push({
        id: msg.params.requestId,
        method: req.method,
        url: req.url,
        postData: req.postData ?? null,
        ts: msg.params.timestamp,
        status: null,
      });
    } else if (msg.method === "Network.responseReceived") {
      const hit = this._requests.find((item) => item.id === msg.params.requestId);
      if (hit) hit.status = msg.params.response.status;
    } else if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
      const text = (msg.params.args || [])
        .map((a) => a.value ?? a.description ?? "")
        .join(" ");
      this._consoleErrors.push(text);
    } else if (msg.method === "Runtime.exceptionThrown") {
      const details = msg.params.exceptionDetails;
      const desc = details.exception?.description || details.text || "未知异常";
      this._consoleErrors.push(desc);
    }
  }

  send(method, params = {}) {
    const id = this._nextId++;
    const payload = JSON.stringify({ id, method, params });
    return new Promise((resolve, reject) => {
      this._pending.set(id, { resolve, reject, method });
      this.ws.send(payload);
    });
  }

  /** 设置视口大小，可选切到移动端模拟（mobile）并启用触屏（touch）。 */
  async viewport(width, height, mobile = false, touch = false) {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    });
    if (touch) await this.touch(true);
  }

  /**
   * 导航到 url。
   * @param {string} url
   * @param {string|false|null} [wait] - 省略或 "load"：等 document.readyState==='complete'。
   *   传一个 CSS 选择器字符串：等该元素出现在 DOM 里（用于等 React 挂载完某个控件）。
   *   传 false/null：不等待，导航发出去就返回。
   */
  async goto(url, wait = "load") {
    await this.send("Page.navigate", { url });
    if (wait === false || wait === null) return;
    if (wait === "load" || wait === undefined) {
      await waitFor(() => this.js("document.readyState").then((v) => v === "complete"), {
        label: `${url} 加载完成`,
      });
      return;
    }
    await waitFor(() => this.js(`!!document.querySelector(${JSON.stringify(wait)})`), {
      label: `${url} 出现元素 ${wait}`,
    });
  }

  /**
   * 在页面里执行一段表达式，返回 JSON 结果。页面异常会抛出。
   * 要用 await，把表达式包成立即执行的 async 函数：`js("(async () => { ... })()")`。
   */
  async js(expr) {
    const result = await this.send("Runtime.evaluate", {
      expression: expr,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      const details = result.exceptionDetails;
      const desc = details.exception?.description || details.text || JSON.stringify(details);
      throw new Error(`页面异常: ${desc}`);
    }
    return result.result.value;
  }

  async _elementCenter(selector) {
    const box = await this.js(`
      (() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        el.scrollIntoView({ block: "center", inline: "center" });
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()
    `);
    if (!box) throw new Error(`选择器找不到元素: ${selector}`);
    return box;
  }

  /** 真实鼠标事件点击（元素中心），不是 el.click()。 */
  async click(selector) {
    const { x, y } = await this._elementCenter(selector);
    await this.clickAt(x, y);
  }

  /** 在明确坐标上做一次真实鼠标点击——click(selector) 内部也是走这里。 */
  async clickAt(x, y) {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
    await delay(20);
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x,
      y,
      button: "left",
      clickCount: 1,
    });
  }

  /**
   * 真实触摸「点一下」。开了 setEmitTouchEventsForMouse 之后，
   * Input.dispatchMouseEvent 会被转成触摸事件并在某些页面上一直不返回，
   * 触屏场景一律用这个而不是 clickAt。
   */
  async tap(x, y) {
    await this.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y, id: 1 }] });
    await delay(30);
    await this.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }

  /** 按文案定位 + tap 的组合（触屏版 clickText）。 */
  async tapText(text, opts = {}) {
    const box = await this.findByText(text, opts);
    if (!box) throw new Error(`按文案找不到元素: ${JSON.stringify(text)}`);
    await this.tap(Math.round(box.x), Math.round(box.y));
  }

  /**
   * 真实鼠标拖拽：按下 → 分 steps 帧移动 → 松开。用来验「整卡拖动」这类
   * 必须越过位移阈值才生效的交互（直接 dispatch 一次 mouseMoved 是不够的）。
   */
  async drag(from, to, { steps = 12, pauseMs = 12 } = {}) {
    await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: from.x, y: from.y });
    await this.send("Input.dispatchMouseEvent", {
      type: "mousePressed", x: from.x, y: from.y, button: "left", clickCount: 1,
    });
    for (let i = 1; i <= steps; i += 1) {
      const x = from.x + ((to.x - from.x) * i) / steps;
      const y = from.y + ((to.y - from.y) * i) / steps;
      await this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, buttons: 1 });
      await delay(pauseMs);
    }
    await this.send("Input.dispatchMouseEvent", {
      type: "mouseReleased", x: to.x, y: to.y, button: "left", clickCount: 1,
    });
  }

  /**
   * 双指 pinch：两个触点从 startGap 拉开/收拢到 endGap，围绕 center。
   * 走 Input.dispatchTouchEvent —— 只有真的两个 touch point 才会走到面板的
   * pinch 分支，鼠标滚轮验不了这条路。
   */
  async pinch(center, startGap, endGap, { steps = 10, pauseMs = 16 } = {}) {
    const pts = (gap) => [
      { x: center.x - gap / 2, y: center.y, id: 1 },
      { x: center.x + gap / 2, y: center.y, id: 2 },
    ];
    await this.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: pts(startGap) });
    for (let i = 1; i <= steps; i += 1) {
      const gap = startGap + ((endGap - startGap) * i) / steps;
      await this.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: pts(gap) });
      await delay(pauseMs);
    }
    await this.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }

  /** 单指滑动（触屏）。用来验「在画布上单指拖动不会带着页面一起滚」。 */
  async swipe(from, to, { steps = 10, pauseMs = 16 } = {}) {
    await this.send("Input.dispatchTouchEvent", {
      type: "touchStart", touchPoints: [{ x: from.x, y: from.y, id: 1 }],
    });
    for (let i = 1; i <= steps; i += 1) {
      const x = from.x + ((to.x - from.x) * i) / steps;
      const y = from.y + ((to.y - from.y) * i) / steps;
      await this.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y, id: 1 }] });
      await delay(pauseMs);
    }
    await this.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }

  /**
   * 找页面里 textContent 精确等于 text 的元素（可选按 CSS 选择器 within 限定
   * 搜索范围），返回它的中心坐标；找不到返回 null。用于没有 id/data-testid、
   * 只能按文案定位的下拉菜单项之类的场景。
   */
  async findByText(text, { within = "body" } = {}) {
    return this.js(`
      (() => {
        const root = document.querySelector(${JSON.stringify(within)});
        if (!root) return null;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        const target = ${JSON.stringify(text)};
        let best = null;
        while (walker.nextNode()) {
          const el = walker.currentNode;
          if ((el.textContent || "").trim() === target) { best = el; }
        }
        if (!best) return null;
        best.scrollIntoView({ block: "center", inline: "center" });
        const r = best.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()
    `);
  }

  /** findByText 定位 + clickAt 点击的组合，找不到会抛错。 */
  async clickText(text, opts = {}) {
    const box = await this.findByText(text, opts);
    if (!box) throw new Error(`按文案找不到元素: ${JSON.stringify(text)}`);
    await this.clickAt(box.x, box.y);
  }

  /**
   * 先 focus 目标元素，再用 Input.insertText 打字——不要直接赋 element.value，
   * React 受控输入只认合成事件，直接赋值会被下一次渲染吞掉。
   */
  async type(selector, text) {
    // el.focus() 本身返回 undefined，不能拿它的返回值判断"找没找到"——
    // 得先确认元素存在，再单独调用 focus()。
    const found = await this.js(`
      (() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return false;
        el.focus();
        return true;
      })()
    `);
    if (!found) throw new Error(`选择器找不到元素（focus 失败）: ${selector}`);
    await this.send("Input.insertText", { text });
  }

  /** modifiers 是 CDP 位掩码：Alt=1 Ctrl=2 Meta/Cmd=4 Shift=8，可以按位或组合。 */
  async key(name, modifiers = 0) {
    await this.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: name,
      modifiers,
      windowsVirtualKeyCode: KEY_CODES[name],
      nativeVirtualKeyCode: KEY_CODES[name],
    });
    await this.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: name,
      modifiers,
      windowsVirtualKeyCode: KEY_CODES[name],
      nativeVirtualKeyCode: KEY_CODES[name],
    });
  }

  /**
   * 截图存到 path。可选 clip={x,y,width,height} 截取局部；fullPage=true 截整页
   * （超出视口的部分也截）。
   */
  async shot(path, { clip, fullPage = false } = {}) {
    const params = { format: "png" };
    if (clip) params.clip = { ...clip, scale: 1 };
    if (fullPage) params.captureBeyondViewport = true;
    const { data } = await this.send("Page.captureScreenshot", params);
    writeFileSync(path, Buffer.from(data, "base64"));
    return path;
  }

  /** features 例如 [{name:"prefers-color-scheme", value:"dark"}]。传 [] 清除模拟。 */
  async emulate_media(features) {
    await this.send("Emulation.setEmulatedMedia", { features });
  }

  /** 打开/关闭触屏模拟（影响 matchMedia('(pointer: coarse)') 等）。 */
  async touch(on) {
    await this.send("Emulation.setTouchEmulationEnabled", {
      enabled: on,
      maxTouchPoints: on ? 5 : 1,
    });
    await this.send("Emulation.setEmitTouchEventsForMouse", {
      enabled: on,
      configuration: "mobile",
    });
  }

  /** 目前收集到的 console.error / 未捕获异常文本列表（不清空）。 */
  console_errors() {
    return this._consoleErrors.slice();
  }

  /** 目前记录到的请求 {method, url} 列表（不清空）。 */
  requests() {
    return this._requests.slice();
  }

  /** 清空请求记录——通常在"接下来这一步应该发出几个请求"之前调用。 */
  reset_requests() {
    this._requests = [];
  }

  /** 走 /login 表单登录：填邮箱/密码、点提交、等跳出登录页。
   *  （新壳已接管 /login；/next/login 现在只是一条 302 兼容跳转。） */
  async login(email, password, { baseUrl = "http://127.0.0.1:8814" } = {}) {
    await this.goto(`${baseUrl}/login`, "#auth-email");
    await this.type("#auth-email", email);
    await this.type("#auth-password", password);
    await this.click('button[type="submit"]');
    await waitFor(
      async () => {
        const path = await this.js("location.pathname");
        return path !== "/login";
      },
      { timeoutMs: 10000, label: "登录后跳转离开 /login" },
    );
  }

  async close() {
    // 附着模式：先把自己建的浏览器上下文销毁（连同它下面的页面一起），
    // 再断开。销毁要走 browser 级连接，页面级的这条 ws 上发不了。
    if (this._ownedContextId) {
      const contextId = this._ownedContextId;
      this._ownedContextId = null;
      try {
        const res = await fetch(`http://127.0.0.1:${this.port}/json/version`, {
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
          const browser = new Chrome({ port: this.port });
          try {
            await browser._connectSocket((await res.json()).webSocketDebuggerUrl);
            await browser.send("Target.disposeBrowserContext", { browserContextId: contextId });
          } finally {
            browser.ws?.close();
          }
        }
      } catch {
        /* 外部 Chrome 已经不在或已无响应时不阻塞收尾 */
      }
    }
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    try {
      if (this.proc && this.proc.exitCode === null && this.proc.signalCode === null) {
        const exited = new Promise((resolve) => this.proc.once("exit", resolve));
        this.proc.kill("SIGKILL");
        await exited;
      }
    } catch {
      /* ignore */
    }
  }
}

// Input.dispatchKeyEvent 对常见键给出 virtual key code，未知键留空交给 Chrome 自己猜。
const KEY_CODES = {
  Enter: 13,
  Tab: 9,
  Escape: 27,
  Backspace: 8,
  ArrowDown: 40,
  ArrowUp: 38,
  ArrowLeft: 37,
  ArrowRight: 39,
};
