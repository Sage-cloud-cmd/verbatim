import { setTimeout as delay } from "node:timers/promises";
import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8834";
const TAB = '[role="tablist"][aria-label="AI 工作区"]';
const chrome = await Chrome.launch({ name: "mm-burst", width: 1280, height: 900 });
const box = (id) => chrome.js(`(() => {
  const el = document.querySelector('[data-node-id="${id}"]');
  const c = document.querySelector('[class*="canvas"]').getBoundingClientRect();
  if (!el) return { missing: true };
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  return { x: Math.round(x), y: Math.round(y), w: Math.round(r.width), h: Math.round(r.height),
    inside: x > c.left + 60 && x < c.right - 120 && y > c.top + 60 && y < c.bottom - 120,
    canvas: { l: Math.round(c.left), t: Math.round(c.top), r: Math.round(c.right), b: Math.round(c.bottom) } };
})()`);
try {
  await chrome.viewport(1280, 900);
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.goto(`${BASE}/next/tasks/seed-mm-rich`, TAB);
  await chrome.clickText("思维导图", { within: TAB });
  await delay(1500);
  await chrome.clickText("适合画布");
  await delay(400);
  await chrome.reset_requests();
  for (const id of ["t0", "b0", "p0"]) {
    const b = await box(id);
    console.log(id, JSON.stringify(b));
    if (!b.inside) { console.log("  跳过（不在视口里）"); continue; }
    await chrome.drag({ x: b.x, y: b.y }, { x: b.x + 45, y: b.y + 45 }, { steps: 3, pauseMs: 3 });
    await delay(60);
    console.log("  拖后:", JSON.stringify(await box(id)));
  }
  await delay(2500);
  const patches = chrome.requests().filter(r => r.method === "PATCH" && r.url.includes("/mindmap"));
  for (const [i, r] of patches.entries()) {
    const body = JSON.parse(r.postData);
    console.log(`PATCH#${i + 1} status=${r.status} rev=${body.expected_mindmap_revision} ts=${r.ts.toFixed(3)} positions=${JSON.stringify(Object.keys(body.positions))}`);
  }
  console.log("server:", await chrome.js(`(async()=>{const r=await fetch('/api/tasks/seed-mm-rich');const j=await r.json();return Object.keys(j.mindmap.positions||{});})()`));
  console.log("errors:", chrome.console_errors());
} finally { await chrome.close(); }
