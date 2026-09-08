/**
 * 思维导图（T6）桌面端验证。全部在隔离环境 8834 上跑，8765 一行不碰。
 * 截图落在 shots/mindmap/。
 */
import { setTimeout as delay } from "node:timers/promises";
import { Chrome } from "./cdp.mjs";

const BASE = "http://127.0.0.1:8834";
const SHOTS = "./shots/mindmap";
const TAB = '[role="tablist"][aria-label="AI 工作区"]';
const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(`${ok ? "✔" : "✘"} ${name}${detail ? ` — ${detail}` : ""}`);
}

/** 第二个客户端：直接走 API，用自己的会话 cookie，模拟「另一个页面/设备」。 */
async function apiClient(email, password) {
  const res = await fetch(`${BASE}/api/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`第二个客户端登录失败 ${res.status}`);
  const cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const call = async (path, init = {}) => {
    const r = await fetch(`${BASE}${path}`, {
      ...init,
      headers: { "content-type": "application/json", cookie, ...(init.headers ?? {}) },
    });
    const body = await r.json().catch(() => null);
    return { status: r.status, body };
  };
  return { call };
}

async function openMindmap(chrome, taskId) {
  await chrome.goto(`${BASE}/next/tasks/${taskId}`, TAB);
  await chrome.clickText("思维导图", { within: TAB });
  await chrome.js(`(async () => {
    for (let i = 0; i < 80; i += 1) {
      if (document.querySelectorAll('[data-node-id]').length) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return false;
  })()`);
  await delay(500);
}

const cardBox = (id) => `(() => {
  const el = document.querySelector('[data-node-id=${JSON.stringify(id)}]');
  const canvas = document.querySelector('[class*="canvas"]');
  if (!el || !canvas) return null;
  const r = el.getBoundingClientRect();
  const c = canvas.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  return {
    x, y, left: r.left, top: r.top, w: r.width, h: r.height,
    inside: x > c.left + 8 && x < c.right - 8 && y > c.top + 8 && y < c.bottom - 8,
  };
})()`;

/**
 * 拿一张卡片可拖的坐标。画布是可平移的世界，卡片完全可能在视口外——
 * 直接对着视口外的坐标 dispatch 鼠标事件不会有任何反应，那会把「拖动没生效」
 * 误读成「保存队列坏了」。先「适合画布」把整张图收进视口再取坐标。
 */
async function draggableBox(chrome, id) {
  let box = await chrome.js(cardBox(id));
  if (box && box.inside) return box;
  await chrome.clickText("适合画布");
  await delay(400);
  box = await chrome.js(cardBox(id));
  return box && box.inside ? box : null;
}

const chrome = await Chrome.launch({ name: "mm-desktop", width: 1280, height: 900 });
try {
  await chrome.viewport(1280, 900);
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });

  /* ── 1. 富笔记：首屏 / 亮暗两套截图 ─────────────────────────────── */
  await openMindmap(chrome, "seed-mm-rich");
  const shape = await chrome.js(`(() => {
    const stage = document.querySelector('[data-layout-ms]');
    const canvas = document.querySelector('[class*="canvas"]');
    return {
      cards: document.querySelectorAll('[data-node-id]').length,
      links: document.querySelectorAll('path[data-edge]').length,
      layoutMs: Number(stage.dataset.layoutMs),
      touchAction: getComputedStyle(canvas).touchAction,
      count: document.querySelector('[class*="count"]').textContent,
      zoom: document.querySelector('[class*="zoom"]').textContent,
      density: [...document.querySelectorAll('[class*="segment"]')].map(b => b.textContent + ':' + b.getAttribute('aria-pressed')),
    };
  })()`);
  record("富笔记渲染", shape.cards >= 40 && shape.cards <= 60 && shape.links === shape.cards - 1,
    `${shape.cards} 张卡 / ${shape.links} 条边 / ${shape.count.replace(/\s+/g,' ')} / 首屏缩放 ${shape.zoom}`);
  record("画布 touch-action: none", shape.touchAction === "none", shape.touchAction);
  await chrome.shot(`${SHOTS}/01-rich-1280-light.png`);

  await chrome.emulate_media([{ name: "prefers-color-scheme", value: "dark" }]);
  await delay(300);
  await chrome.shot(`${SHOTS}/02-rich-1280-dark.png`);
  await chrome.emulate_media([]);
  await delay(300);

  /* ── 2. 折叠 / 展开 ─────────────────────────────────────────────── */
  const before = shape.cards;
  await chrome.clickText("全部收起");
  await delay(400);
  const folded = await chrome.js(`document.querySelectorAll('[data-node-id]').length`);
  await chrome.shot(`${SHOTS}/03-collapsed.png`);
  await chrome.clickText("全部展开");
  await delay(400);
  const expanded = await chrome.js(`document.querySelectorAll('[data-node-id]').length`);
  record("全部收起 / 展开", folded < before && expanded === before, `${before} → ${folded} → ${expanded}`);

  /* ── 3. 缩放：按钮 + 滚轮 + 适合画布 ────────────────────────────── */
  const zoomNow = () => chrome.js(`Number(document.querySelector('[class*="zoom"]').textContent.replace('%',''))`);
  const z0 = await zoomNow();
  await chrome.click('button[aria-label="放大"]');
  await chrome.click('button[aria-label="放大"]');
  const z1 = await zoomNow();
  await chrome.click('button[aria-label="缩小"]');
  const z2 = await zoomNow();
  const canvasCenter = await chrome.js(`(() => { const r = document.querySelector('[class*="canvas"]').getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; })()`);
  await chrome.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: canvasCenter.x, y: canvasCenter.y, deltaX: 0, deltaY: -240 });
  await delay(200);
  const z3 = await zoomNow();
  await chrome.clickText("适合画布");
  await delay(300);
  const z4 = await zoomNow();
  record("缩放：按钮 / 滚轮 / 适合画布",
    z1 > z0 && z2 < z1 && z3 > z2 && z4 !== z3,
    `初始 ${z0}% → 放大两次 ${z1}% → 缩小 ${z2}% → 滚轮 ${z3}% → 适合画布 ${z4}%`);
  await chrome.shot(`${SHOTS}/04-fit-to-canvas.png`);

  /* ── 4. 密度 ────────────────────────────────────────────────────── */
  const heightOf = () => chrome.js(`(() => { const el = document.querySelector('[data-node-id="t0"]'); return el ? Math.round(el.getBoundingClientRect().height) : 0; })()`);
  await chrome.clickText("适合画布");
  await delay(200);
  const fullH = await heightOf();
  await chrome.clickText("只看标题");
  await delay(500);
  const titleH = await heightOf();
  const textGone = await chrome.js(`document.querySelectorAll('[class*="cardText"]').length`);
  await chrome.shot(`${SHOTS}/05-density-titles.png`);
  record("密度切换", titleH < fullH && textGone === 0, `完整 ${fullH}px → 只看标题 ${titleH}px，正文节点 ${textGone} 个`);
  await chrome.clickText("完整");
  await delay(400);

  /* ── 5. 全屏 ────────────────────────────────────────────────────── */
  await chrome.clickText("全屏");
  await delay(600);
  const fs = await chrome.js(`(() => {
    const el = document.querySelector('[class*="fullscreen"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), parent: el.parentElement.tagName, overflow: document.body.style.overflow };
  })()`);
  await chrome.shot(`${SHOTS}/06-fullscreen.png`);
  await chrome.key("Escape");
  await delay(500);
  const afterEsc = await chrome.js(`(() => ({
    gone: !document.querySelector('[class*="fullscreen"]'),
    focus: document.activeElement.textContent,
    overflow: document.body.style.overflow,
  }))()`);
  record("全屏 + Esc 退出 + 焦点归位",
    fs && fs.w === 1280 && fs.parent === "BODY" && fs.overflow === "hidden" && afterEsc.gone && afterEsc.focus === "全屏" && afterEsc.overflow === "",
    `全屏 ${fs?.w}×${fs?.h} 挂在 ${fs?.parent}，退出后焦点在「${afterEsc.focus}」`);

  /* ── 6. 拖一个节点 = 恰好一条 PATCH，请求体只含 positions ────────── */
  await chrome.clickText("适合画布");
  await delay(300);
  await chrome.reset_requests();
  const box1 = await draggableBox(chrome, "t0");
  await chrome.drag({ x: box1.x, y: box1.y }, { x: box1.x + 90, y: box1.y + 60 });
  await delay(900);
  const patches = chrome.requests().filter((r) => r.method === "PATCH" && r.url.includes("/mindmap"));
  const body1 = patches[0] ? JSON.parse(patches[0].postData) : null;
  record("拖一个节点 → 恰 1 条 PATCH，只带 positions",
    patches.length === 1 && body1 && Object.keys(body1.nodes).length === 0 && Object.keys(body1.positions).length === 1 && patches[0].status === 200,
    `${patches.length} 条，状态 ${patches[0]?.status}，positions=${JSON.stringify(body1?.positions)}，nodes=${JSON.stringify(body1?.nodes)}`);

  /* ── 7. 连拖三个节点：串行、revision 递增、0 个 409 ──────────────── */
  await chrome.clickText("适合画布");
  await delay(400);
  // 三张卡片的坐标**一次性**取好，然后不做任何中间查询、背靠背连拖——这才是
  // 「快速连拖」。每拖一下就重新查一次坐标的话，一次 PATCH 的往返（本机约 65ms）
  // 早就飞完了，验不到「有一条在飞时后面的改动会不会并发发出去」。
  const burstBoxes = await chrome.js(`(() => {
    const c = document.querySelector('[class*="canvas"]').getBoundingClientRect();
    return [...document.querySelectorAll('[data-node-id]')]
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { id: el.dataset.nodeId, x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })
      .filter((b) => b.x > c.left + 80 && b.x < c.right - 160 && b.y > c.top + 80 && b.y < c.bottom - 160)
      .slice(0, 3);
  })()`);
  const burstIds = burstBoxes.map((b) => b.id);
  await chrome.reset_requests();
  let dragged = 0;
  for (const b of burstBoxes) {
    await chrome.drag({ x: b.x, y: b.y }, { x: b.x + 45, y: b.y + 45 }, { steps: 3, pauseMs: 2 });
    dragged += 1;
  }
  await delay(2000);
  const serverPositions = await chrome.js(`(async () => {
    const r = await fetch('/api/tasks/seed-mm-rich');
    const j = await r.json();
    return Object.keys(j.mindmap.positions || {});
  })()`);
  const burst = chrome.requests().filter((r) => r.method === "PATCH" && r.url.includes("/mindmap"));
  const revs = burst.map((r) => JSON.parse(r.postData).expected_mindmap_revision);
  const conflicts = burst.filter((r) => r.status === 409).length;
  const overlapping = burst.some((a, i) => burst.slice(i + 1).some((b) => b.ts < a.ts));
  const uniqueRevs = new Set(revs).size === revs.length;
  const bodies = burst.map((r) => Object.keys(JSON.parse(r.postData).positions).length);
  const allSaved = burstIds.every((id) => serverPositions.includes(id));
  record("连拖三个节点 → PATCH 串行、revision 各不相同、0 个 409、三次结果都落库",
    dragged === 3 && burst.length >= 1 && burst.length <= 3 &&
      conflicts === 0 && uniqueRevs && !overlapping && allSaved,
    `拖动 ${burstIds.join("/")} → ${burst.length} 条 PATCH（间隔 ${burst.map((r, i) => i ? Math.round((r.ts - burst[i-1].ts) * 1000) : 0).slice(1).join("/")}ms），` +
    `expected_mindmap_revision=${JSON.stringify(revs)}，每条 positions 条数=${JSON.stringify(bodies)}，` +
    `服务端最终存下 ${JSON.stringify(serverPositions)}，409=${conflicts}`);

  /* ── 8. 编辑标题与正文 → PATCH nodes → 刷新后仍在 ────────────────── */
  await chrome.reset_requests();
  await chrome.js(`(() => {
    const card = document.querySelector('[data-node-id="t0"]');
    card.scrollIntoView({ block: 'center', inline: 'center' });
    [...card.querySelectorAll('button')].find(b => b.textContent === '编辑').click();
    return true;
  })()`);
  await delay(400);
  await chrome.js(`(() => {
    const input = document.querySelector('[data-node-id="t0"] input');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, '我改过的主干标题');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const area = document.querySelector('[data-node-id="t0"] textarea');
    const areaSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
    areaSetter.call(area, '这是我手写的完整讲解。');
    area.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await chrome.shot(`${SHOTS}/07-editing.png`);
  await chrome.js(`[...document.querySelectorAll('[data-node-id="t0"] button')].find(b => b.textContent === '保存').click()`);
  await delay(1200);
  const editPatch = chrome.requests().filter((r) => r.method === "PATCH" && r.url.includes("/mindmap"));
  const editBody = editPatch[0] ? JSON.parse(editPatch[0].postData) : null;
  await openMindmap(chrome, "seed-mm-rich");
  const persisted = await chrome.js(`(() => {
    const el = document.querySelector('[data-node-id="t0"] h3');
    return el ? el.textContent : null;
  })()`);
  record("编辑标题/正文 → PATCH nodes → 刷新后仍在",
    editPatch.length === 1 && editBody?.nodes?.t0?.label === "我改过的主干标题" && persisted === "我改过的主干标题",
    `${editPatch.length} 条 PATCH，nodes.t0=${JSON.stringify(editBody?.nodes?.t0)}，刷新后标题「${persisted}」`);

  /* ── 9. 另一个客户端改笔记 → 3 秒内重建 + 覆盖层丢弃 + 提示 ──────── */
  const other = await apiClient("member-active-2@example.test", "probe-pass-12345");
  const snapshot = await other.call("/api/tasks/seed-mm-rich");
  const changed = `${snapshot.body.summary_md}\n\n## 四、后来补的一段\n\n- 这是另一个客户端加的要点 [40:00]\n`;
  const summaryRes = await other.call("/api/tasks/seed-mm-rich/summary", {
    method: "PATCH",
    body: JSON.stringify({
      summary_md: changed,
      expected_content_revision: snapshot.body.content_revision,
      expected_summary_signature: snapshot.body.mindmap_source_signature,
    }),
  });
  // ⚠ useDetailTask 的 refetchInterval 只在 pending/processing 时续拍，success
  // 任务不会每 3 秒自己回源。真实用户触发回源的路径是 useRefreshOnVisible
  // （切回标签页）——这里就走那条路，dispatch 一次 visibilitychange。
  await chrome.js(`document.dispatchEvent(new Event('visibilitychange'))`);
  const rebuilt = await chrome.js(`(async () => {
    for (let i = 0; i < 60; i += 1) {
      const hint = [...document.querySelectorAll('[role="status"]')].map(n => n.textContent).join(' | ');
      if (hint.includes('笔记已更新')) {
        return {
          hint,
          cards: document.querySelectorAll('[data-node-id]').length,
          t0: document.querySelector('[data-node-id="t0"] h3')?.textContent,
          waited: i * 100,
        };
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return { hint: null, waited: 6000 };
  })()`);
  await chrome.shot(`${SHOTS}/08-notes-changed.png`);
  record("另一客户端改笔记 → 树重建 + 覆盖层丢弃 + 提示一次",
    summaryRes.status === 200 && rebuilt.hint && rebuilt.waited <= 4000 && rebuilt.t0 !== "我改过的主干标题",
    `${rebuilt.waited}ms 内出现「${rebuilt.hint}」，t0 标题回到「${rebuilt.t0}」，节点 ${rebuilt.cards}`);

  /* ── 10. 另一个客户端先改导图，页面上再拖 → 409 提示 ─────────────── */
  await openMindmap(chrome, "seed-mm-rich");
  const now = await other.call("/api/tasks/seed-mm-rich");
  const bump = await other.call("/api/tasks/seed-mm-rich/mindmap", {
    method: "PATCH",
    body: JSON.stringify({
      nodes: { root: { label: "另一个页面改的主线", text: "" } },
      positions: {},
      source_signature: now.body.mindmap_source_signature,
      expected_mindmap_revision: now.body.mindmap_revision,
    }),
  });
  await chrome.reset_requests();
  const box3 = await draggableBox(chrome, "t1");
  await chrome.drag({ x: box3.x, y: box3.y }, { x: box3.x + 70, y: box3.y + 50 });
  await delay(1200);
  const conflictReq = chrome.requests().filter((r) => r.method === "PATCH" && r.url.includes("/mindmap"));
  const conflictUi = await chrome.js(`(() => {
    const texts = [...document.querySelectorAll('[role="status"]')].map(n => n.textContent);
    return {
      notice: texts.find(t => t.includes('未保存') || t.includes('刷新')) ?? null,
      hasRefresh: [...document.querySelectorAll('button')].some(b => b.textContent === '刷新'),
    };
  })()`);
  await chrome.shot(`${SHOTS}/09-conflict-409.png`);
  record("另一客户端先改导图 → 本页拖动收到 409 + 内联提示与「刷新」",
    bump.status === 200 && conflictReq[0]?.status === 409 && conflictUi.notice && conflictUi.hasRefresh,
    `PATCH 状态 ${conflictReq[0]?.status}，提示「${conflictUi.notice}」`);

  /* ── 11. 点带时间戳的节点 → 播放器 currentTime 变化 ──────────────── */
  await openMindmap(chrome, "seed-mm-rich");
  const seek = await chrome.js(`(async () => {
    const video = document.querySelector('video');
    if (!video) return { error: '页面上没有 <video>' };
    const beforeTime = video.currentTime;
    const card = [...document.querySelectorAll('[data-node-id]')].find(c => {
      const t = c.querySelector('[class*="timestamp"]');
      return t && t.textContent.trim() !== '00:00';
    });
    if (!card) return { error: '找不到带非零时间戳的节点' };
    const stamp = card.querySelector('[class*="timestamp"]').textContent.trim();
    card.querySelector('[class*="timestamp"]').click();
    await new Promise(r => setTimeout(r, 500));
    return { beforeTime, afterTime: video.currentTime, stamp, id: card.dataset.nodeId, readyState: video.readyState };
  })()`);
  const expected = seek.stamp ? Number(seek.stamp.split(":")[0]) * 60 + Number(seek.stamp.split(":")[1]) : -1;
  record("点带时间戳的节点 → 播放器 currentTime 真的跳过去",
    !seek.error && Math.abs(seek.afterTime - expected) < 1.5,
    seek.error ?? `节点 ${seek.id} 时间戳 ${seek.stamp}（=${expected}s），currentTime ${seek.beforeTime} → ${seek.afterTime}，video.readyState=${seek.readyState}`);

  /* ── 12. 键盘：Tab 走到卡片、Enter 跳时间、编辑态 Esc 只关编辑 ───── */
  const keyboard = await chrome.js(`(async () => {
    const card = document.querySelector('[data-node-id="t1"]');
    card.focus();
    const focused = document.activeElement === card;
    const tabIndex = card.tabIndex;
    const video = document.querySelector('video');
    video.currentTime = 0;
    card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await new Promise(r => setTimeout(r, 400));
    const jumped = video.currentTime;
    return { focused, tabIndex, jumped };
  })()`);
  await chrome.js(`[...document.querySelectorAll('[data-node-id="t1"] button')].find(b => b.textContent === '编辑').click()`);
  await delay(400);
  await chrome.click('[data-node-id="t1"] input');
  await chrome.key("Escape");
  await delay(400);
  const esc = await chrome.js(`(() => ({
    editorClosed: !document.querySelector('[data-node-id="t1"] input'),
    panelAlive: document.querySelectorAll('[data-node-id]').length > 0,
    fullscreenGone: !document.querySelector('[class*="fullscreen"]'),
  }))()`);
  record("键盘：卡片可聚焦、Enter 跳时间、编辑态 Esc 只关编辑不关面板",
    keyboard.focused && keyboard.tabIndex === 0 && keyboard.jumped > 0 && esc.editorClosed && esc.panelAlive,
    `tabIndex=${keyboard.tabIndex}，Enter 后 currentTime=${keyboard.jumped}，Esc 后编辑器关闭=${esc.editorClosed} 面板还在=${esc.panelAlive}`);

  /* ── 13. 章节降级树：12 章抽稀到 10 + 提示 ──────────────────────── */
  await openMindmap(chrome, "seed-mm-chapters");
  const chapters = await chrome.js(`(() => ({
    cards: document.querySelectorAll('[data-node-id]').length,
    kinds: [...new Set([...document.querySelectorAll('[class*="kind"]')].map(k => k.textContent))],
    hint: [...document.querySelectorAll('[class*="hint"]')].map(n => n.textContent).join(' | '),
    count: document.querySelector('[class*="count"]').textContent,
  }))()`);
  await chrome.shot(`${SHOTS}/10-chapters-only.png`);
  record("只有章节：抽稀到 10 + 「生成 AI 笔记后可获得完整知识结构」",
    chapters.cards === 11 && chapters.hint.includes("生成 AI 笔记后可获得完整知识结构"),
    `${chapters.cards} 张卡（1 根 + 10 章），角标 ${JSON.stringify(chapters.kinds)}，提示「${chapters.hint}」`);

  /* ── 14. 自动排版把位置清空 ─────────────────────────────────────── */
  await openMindmap(chrome, "seed-mm-rich");
  await chrome.reset_requests();
  const auto = await chrome.js(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.textContent === '自动排版');
    return { disabled: btn.disabled };
  })()`);
  const boxA = await draggableBox(chrome, "t2");
  await chrome.drag({ x: boxA.x, y: boxA.y }, { x: boxA.x + 100, y: boxA.y - 60 });
  await delay(900);
  const moved = await chrome.js(cardBox("t2"));
  await chrome.clickText("自动排版");
  await delay(1200);
  const restored = await chrome.js(cardBox("t2"));
  const autoPatch = chrome.requests().filter((r) => r.method === "PATCH" && r.url.includes("/mindmap"));
  const lastBody = autoPatch.length ? JSON.parse(autoPatch[autoPatch.length - 1].postData) : null;
  record("自动排版：位置回到自动布局并清空 positions",
    Object.keys(lastBody?.positions ?? { x: 1 }).length === 0 && Math.abs(restored.left - moved.left) > 10,
    `拖动前按钮 disabled=${auto.disabled}；最后一条 PATCH positions=${JSON.stringify(lastBody?.positions)}`);

  /* ── 15. console 干净 ───────────────────────────────────────────── */
  const errors = chrome.console_errors();
  record("console 无报错", errors.length === 0, errors.join(" | ") || "空");

  console.log("\n== 汇总 ==");
  console.log(`${results.filter((r) => r.ok).length}/${results.length} 项通过`);
  for (const r of results.filter((r) => !r.ok)) console.log(`  未通过：${r.name} — ${r.detail}`);
} finally {
  await chrome.close();
}
