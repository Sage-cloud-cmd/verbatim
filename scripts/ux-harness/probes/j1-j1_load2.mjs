// J1-1 续：加节流后的冷加载（把「没有 gzip + 大 bundle」的代价量出来），
// 以及骨架屏到底出不出现。
import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, trackBytes, injectObservers, waitTrue, delay } from "./j1_lib.mjs";

const PROFILES = {
  local: null,
  "4g": { downloadThroughput: (9 * 1024 * 1024) / 8, uploadThroughput: (3 * 1024 * 1024) / 8, latency: 170 },
  "3g": { downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (0.75 * 1024 * 1024) / 8, latency: 300 },
};

const chrome = await Chrome.launch({ name: "j1-load2", width: 1280, height: 900 });
const results = {};
try {
  await chrome.viewport(1280, 900);
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  const bytes = trackBytes(chrome);
  await injectObservers(chrome);

  for (const [name, profile] of Object.entries(PROFILES)) {
    for (const cpu of name === "local" ? [1] : [1, 4]) {
      const label = `${name}${cpu > 1 ? `+cpu${cpu}x` : ""}`;
      await chrome.send("Network.clearBrowserCache");
      await chrome.send("Emulation.setCPUThrottlingRate", { rate: cpu });
      if (profile) {
        await chrome.send("Network.emulateNetworkConditions", { offline: false, ...profile });
      } else {
        await chrome.send("Network.emulateNetworkConditions", { offline: false, downloadThroughput: -1, uploadThroughput: -1, latency: 0 });
      }
      bytes.reset();
      await chrome.goto("about:blank", "load");
      const t0 = Date.now();
      await chrome.goto(`${BASE}/`, "load");
      await waitTrue(chrome, `document.querySelectorAll("[data-testid=task-row]").length > 0`, { timeoutMs: 40000, label: "行渲染" });
      const wall = Date.now() - t0;
      await delay(500);
      const perf = await chrome.js(`
        (() => {
          const nav = performance.getEntriesByType("navigation")[0] || {};
          const paints = Object.fromEntries(performance.getEntriesByType("paint").map(p => [p.name, +p.startTime.toFixed(0)]));
          return {
            responseEnd: +(nav.responseEnd||0).toFixed(0),
            domInteractive: +(nav.domInteractive||0).toFixed(0),
            loadEvent: +(nav.loadEventEnd||0).toFixed(0),
            fcp: paints["first-contentful-paint"] ?? null,
            marks: Object.fromEntries(Object.entries(window.__marks||{}).map(([k,v]) => [k, +v.toFixed(0)])),
            moErr: window.__moErr || null,
            cls: +(window.__cls||0).toFixed(5),
            shifts: (window.__shifts||[]),
            rows: document.querySelectorAll("[data-testid=task-row]").length,
          };
        })()
      `);
      const all = bytes.all().filter(r => r.url.startsWith("http"));
      results[label] = { wallMs: wall, ...perf, requests: all.length, totalKB: +(all.reduce((s,r)=>s+(r.encoded||0),0)/1024).toFixed(1) };
      console.log(label, JSON.stringify(results[label]));
    }
  }

  // 骨架屏是否有机会被看到：把 /api/tasks 单独延迟（用 Fetch 域拦截太重，
  // 这里用 3g 档 + 观察 marks.skeleton 与 marks.firstRow 的差值即可）。
  console.log("\n--- 汇总 ---");
  console.log(JSON.stringify(results, null, 2));
} finally {
  await chrome.close();
}
