// J1-1/J1-2：工作台冷加载 + 空状态。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, trackBytes, injectObservers, waitTrue, delay } from "./j1_lib.mjs";

const out = {};

async function coldLoad(chrome, label, expectRows) {
  const bytes = trackBytes(chrome);
  await injectObservers(chrome);
  bytes.reset();
  chrome.reset_requests();

  await chrome.send("Network.clearBrowserCache");
  const t0 = Date.now();
  await chrome.goto(`${BASE}/`, "load");
  const loadMs = Date.now() - t0;

  // 等列表落定（有行 或 空态）
  await waitTrue(
    chrome,
    `!!document.querySelector("[data-testid=task-row]") || !!document.querySelector("h3")?.textContent?.includes("还没有转录任务")`,
    { timeoutMs: 15000, label: "列表渲染" },
  ).catch(() => null);
  await delay(600); // 让 CLS/其余资源落定

  const perf = await chrome.js(`
    (() => {
      const nav = performance.getEntriesByType("navigation")[0] || {};
      const paints = Object.fromEntries(performance.getEntriesByType("paint").map(p => [p.name, +p.startTime.toFixed(1)]));
      const rows = document.querySelectorAll("[data-testid=task-row]").length;
      return {
        navStart: 0,
        responseEnd: +(nav.responseEnd||0).toFixed(1),
        domContentLoaded: +(nav.domContentLoadedEventEnd||0).toFixed(1),
        loadEvent: +(nav.loadEventEnd||0).toFixed(1),
        fp: paints["first-paint"] ?? null,
        fcp: paints["first-contentful-paint"] ?? null,
        marks: Object.fromEntries(Object.entries(window.__marks||{}).map(([k,v]) => [k, +v.toFixed(1)])),
        cls: +(window.__cls||0).toFixed(5),
        shifts: (window.__shifts||[]).slice(0, 12),
        rows,
        title: document.title,
        hasSkeleton: !!document.querySelector("[aria-busy=true]"),
      };
    })()
  `);

  const reqs = bytes.all().filter(r => !r.url.startsWith("data:") && !r.url.startsWith("devtools"));
  const byType = {};
  let total = 0;
  for (const r of reqs) {
    const t = r.type || "other";
    byType[t] = byType[t] || { n: 0, bytes: 0, urls: [] };
    byType[t].n += 1;
    byType[t].bytes += r.encoded || 0;
    byType[t].urls.push(`${r.url.replace(BASE, "")} ${(r.encoded/1024).toFixed(1)}KB`);
    total += r.encoded || 0;
  }
  out[label] = { loadMs, perf, requestCount: reqs.length, totalKB: +(total/1024).toFixed(1), byType,
    urls: reqs.map(r => `${r.status||"?"} ${r.type} ${(r.encoded/1024).toFixed(1)}KB ${r.url.replace(BASE,"")}`) };
  await chrome.shot(`${SHOTS}/${label}.png`);
  console.log(`--- ${label} ---`);
  console.log(JSON.stringify(out[label], null, 2));
}

const member = await Chrome.launch({ name: "j1-member", width: 1280, height: 900 });
try {
  await member.viewport(1280, 900);
  await member.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await coldLoad(member, "01-cold-load-with-tasks", true);
  console.log("console errors:", member.console_errors());
} finally { await member.close(); }

const empty = await Chrome.launch({ name: "j1-empty", width: 1280, height: 900 });
try {
  await empty.viewport(1280, 900);
  await empty.login("member-active-1@example.test", "probe-pass-12345", { baseUrl: BASE });
  await coldLoad(empty, "02-cold-load-empty", false);
  // 空态：可点入口盘点
  const emptyInfo = await empty.js(`
    (() => {
      const clickable = Array.from(document.querySelectorAll("button, a[href], input, [role=button]"))
        .filter(el => el.offsetParent !== null)
        .map(el => ({ tag: el.tagName, text: (el.textContent||"").trim().slice(0,30), href: el.getAttribute("href")||null, disabled: el.disabled===true }));
      const emptySection = document.querySelector("[class*=empty]");
      const r = emptySection?.getBoundingClientRect();
      return { clickable, emptyBox: r ? {top:+r.top.toFixed(0), h:+r.height.toFixed(0)} : null,
        emptyText: emptySection ? emptySection.innerText.replace(/\\n+/g,' | ').slice(0,400) : null,
        clickableInsideEmpty: emptySection ? emptySection.querySelectorAll("button, a[href]").length : null,
        docHeight: document.documentElement.scrollHeight, viewH: innerHeight };
    })()
  `);
  console.log("--- 空态可点入口 ---");
  console.log(JSON.stringify(emptyInfo, null, 2));
  console.log("console errors:", empty.console_errors());
} finally { await empty.close(); }
