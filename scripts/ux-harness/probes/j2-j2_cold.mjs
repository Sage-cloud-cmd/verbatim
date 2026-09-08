/** J2-1 冷加载：导航→首内容→转录渲染完→播放器可播；JS 体积、请求数、CLS、骨架对位。 */
import { Chrome } from "./cdp.mjs";
const BASE = "http://127.0.0.1:8844";
const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j2";
const TASK = process.env.J2_TASK || "j2-video";
const log = [];
const say = (...a) => { const s = a.join(" "); log.push(s); console.log(s); };

async function measure(chrome, { w, h, label, throttle }) {
  await chrome.viewport(w, h);
  await chrome.send("Network.enable", {});
  if (throttle) {
    await chrome.send("Network.emulateNetworkConditions", {
      offline: false, latency: throttle.latency,
      downloadThroughput: throttle.down, uploadThroughput: throttle.up,
    });
  } else {
    await chrome.send("Network.emulateNetworkConditions", {
      offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
    });
  }
  // 清缓存，保证是冷加载
  await chrome.send("Network.clearBrowserCache", {});
  chrome.reset_requests();

  await chrome.goto(`${BASE}/tasks/${TASK}`, false);
  // 轮询采样：记录关键里程碑第一次成立的时刻（相对 navigationStart）
  const sample = `(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const t = performance.now();
    const segs = document.querySelectorAll('[data-seg]').length;
    const skel = document.querySelectorAll('[aria-busy="true"]').length;
    const v = document.querySelector('video');
    return {
      t, ready: document.readyState,
      segs, skel,
      hasTopbar: !!document.querySelector('header'),
      videoReady: v ? v.readyState : -1,
      navStart: nav ? nav.startTime : 0,
      fcp: (performance.getEntriesByName('first-contentful-paint')[0]||{}).startTime || null,
    };
  })()`;
  const marks = {};
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < 20000) {
    let s;
    try { s = await chrome.js(sample); } catch { await new Promise(r=>setTimeout(r,20)); continue; }
    last = s;
    if (s.hasTopbar && marks.topbar == null) marks.topbar = s.t;
    if (s.skel > 0 && marks.skeleton == null) marks.skeleton = s.t;
    if (s.segs > 0 && marks.segs == null) { marks.segs = s.t; marks.segCount = s.segs; }
    if (s.videoReady >= 3 && marks.videoPlayable == null) marks.videoPlayable = s.t;
    if (marks.segs != null && marks.videoPlayable != null) break;
    await new Promise(r => setTimeout(r, 16));
  }
  if (last?.fcp) marks.fcp = last.fcp;

  // CLS + 资源统计（在页面已加载后读）
  const stats = await chrome.js(`(async () => {
    await new Promise(r => setTimeout(r, 800));
    const res = performance.getEntriesByType('resource');
    let js = 0, css = 0, media = 0, total = 0, n = 0;
    for (const r of res) {
      n++;
      const size = r.transferSize || r.encodedBodySize || 0;
      total += size;
      if (/\\.js(\\?|$)/.test(r.name)) js += size;
      else if (/\\.css(\\?|$)/.test(r.name)) css += size;
      else if (/\\/media/.test(r.name)) media += size;
    }
    const nav = performance.getEntriesByType('navigation')[0] || {};
    return { requests: n, jsBytes: js, cssBytes: css, mediaBytes: media, totalBytes: total,
      domContentLoaded: nav.domContentLoadedEventEnd, loadEvent: nav.loadEventEnd,
      cls: window.__cls || null, shifts: window.__shifts || [] };
  })()`);

  say(`\n## ${label} (${w}x${h}${throttle ? " throttled" : ""}) task=${TASK}`);
  say(`  FCP=${marks.fcp?.toFixed(0) ?? "?"}ms  顶栏=${marks.topbar?.toFixed(0)}ms  骨架首见=${marks.skeleton?.toFixed(0) ?? "未捕获"}ms`);
  say(`  转录首段渲染=${marks.segs?.toFixed(0)}ms (${marks.segCount} 个 data-seg)  播放器可播(readyState>=3)=${marks.videoPlayable?.toFixed(0) ?? "未达"}ms`);
  say(`  DCL=${stats.domContentLoaded?.toFixed(0)}ms load=${stats.loadEvent?.toFixed(0)}ms`);
  say(`  请求数=${stats.requests} JS=${(stats.jsBytes/1024).toFixed(1)}KB CSS=${(stats.cssBytes/1024).toFixed(1)}KB 媒体=${(stats.mediaBytes/1024).toFixed(1)}KB 合计=${(stats.totalBytes/1024).toFixed(1)}KB`);
  const reqs = chrome.requests();
  const api = reqs.filter(r => r.url.includes("/api/"));
  say(`  API 请求 ${api.length} 条: ${api.map(r=>r.method+" "+r.url.replace(BASE,"")).join(" | ")}`);
  return { marks, stats, reqs };
}

const chrome = await Chrome.launch({ name: "j2-cold", width: 1280, height: 900 });
try {
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });

  // CLS 观察器要在导航前注入 —— 用 Page.addScriptToEvaluateOnNewDocument
  await chrome.send("Page.enable", {});
  await chrome.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
      window.__cls = 0; window.__shifts = [];
      try {
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            if (e.hadRecentInput) continue;
            window.__cls += e.value;
            window.__shifts.push({ v: +e.value.toFixed(4), t: Math.round(e.startTime) });
          }
        }).observe({ type: 'layout-shift', buffered: true });
      } catch {}
    `,
  });

  await measure(chrome, { w: 1280, h: 900, label: "冷加载 A · 不限速" });
  await measure(chrome, { w: 1280, h: 900, label: "冷加载 B · 不限速(二次)" });
  const slow = await measure(chrome, { w: 1280, h: 900, label: "冷加载 C · 限速 1.6Mbps/150ms",
    throttle: { latency: 150, down: 200*1024, up: 100*1024 } });
  say(`  CLS=${slow.stats.cls}  位移事件=${JSON.stringify(slow.stats.shifts)}`);

  await measure(chrome, { w: 1024, h: 768, label: "冷加载 D · 1024x768 不限速" });

  // 骨架对位：限速下抓骨架屏，再抓真实内容，比较几何位置
  await chrome.send("Network.emulateNetworkConditions", { offline:false, latency: 400, downloadThroughput: 120*1024, uploadThroughput: 60*1024 });
  await chrome.send("Network.clearBrowserCache", {});
  await chrome.viewport(1280, 900);
  await chrome.goto(`${BASE}/tasks/${TASK}`, false);
  const geomExpr = `(() => {
    const pick = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)}; };
    return {
      firstSeg: pick('[data-seg]'),
      firstSkelLine: pick('[aria-busy="true"] *'),
      panelBodies: [...document.querySelectorAll('[aria-busy="true"]')].map(el=>{const r=el.getBoundingClientRect();return {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)};}),
      stage: pick('video') || pick('[class*="stage"]'),
      title: (document.querySelector('h1')||{}).textContent,
    };
  })()`;
  // 等骨架出现
  let skelGeom = null;
  for (let i = 0; i < 300; i++) {
    const g = await chrome.js(geomExpr).catch(()=>null);
    if (g && g.panelBodies.length) { skelGeom = g; break; }
    await new Promise(r=>setTimeout(r,10));
  }
  if (skelGeom) await chrome.shot(`${OUT}/cold-skeleton-1280.png`);
  say(`\n### 骨架几何 ${JSON.stringify(skelGeom)}`);
  await chrome.js(`(async()=>{ for(let i=0;i<600;i++){ if(document.querySelectorAll('[data-seg]').length) return true; await new Promise(r=>setTimeout(r,20)); } return false; })()`);
  const realGeom = await chrome.js(geomExpr);
  await chrome.shot(`${OUT}/cold-loaded-1280.png`);
  say(`### 真实几何 ${JSON.stringify(realGeom)}`);
  if (skelGeom && realGeom.firstSeg && skelGeom.panelBodies[0]) {
    say(`### 骨架首行 y=${skelGeom.firstSkelLine?.y} vs 真实首句 y=${realGeom.firstSeg.y} → 差 ${Math.abs((skelGeom.firstSkelLine?.y??0)-realGeom.firstSeg.y)}px`);
  }
  say(`\n控制台错误: ${JSON.stringify(chrome.console_errors())}`);
} finally {
  await chrome.close();
  const fs = await import("node:fs");
  fs.writeFileSync(`${OUT}/j2-cold.log`, log.join("\n"));
}
