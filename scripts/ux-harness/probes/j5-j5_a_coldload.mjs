import { Chrome } from "./cdp.mjs";
import { writeFileSync } from "node:fs";

const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j5";
const BASE = "http://127.0.0.1:8874";
const results = {};

const chrome = await Chrome.launch({ name: "j5-cold", width: 1280, height: 900 });
try {
  // Inject a CLS observer before any page script runs.
  await chrome.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
      window.__cls = 0;
      window.__clsEntries = [];
      try {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            if (!entry.hadRecentInput) {
              window.__cls += entry.value;
              window.__clsEntries.push({ value: entry.value, time: entry.startTime });
            }
          }
        }).observe({ type: "layout-shift", buffered: true });
      } catch (e) {}
    `,
  });

  const t0 = Date.now();
  await chrome.goto(`${BASE}/login`, false); // fire navigation, don't block
  // poll for #auth-email to appear
  const pollStart = Date.now();
  let tFirstField = null;
  for (let i = 0; i < 100; i++) {
    const has = await chrome.js(`!!document.getElementById('auth-email')`).catch(() => false);
    if (has) { tFirstField = Date.now(); break; }
    await new Promise((r) => setTimeout(r, 20));
  }
  // wait full load
  let tLoaded = null;
  for (let i = 0; i < 200; i++) {
    const ready = await chrome.js(`document.readyState`).catch(() => "");
    if (ready === "complete") { tLoaded = Date.now(); break; }
    await new Promise((r) => setTimeout(r, 20));
  }

  await new Promise((r) => setTimeout(r, 300)); // settle any late shifts

  const perf = await chrome.js(`
    (() => {
      const nav = performance.getEntriesByType('navigation')[0];
      const paints = performance.getEntriesByType('paint').map(p => ({name: p.name, startTime: p.startTime}));
      return {
        domContentLoaded: nav ? nav.domContentLoadedEventEnd : null,
        loadEvent: nav ? nav.loadEventEnd : null,
        responseEnd: nav ? nav.responseEnd : null,
        transferSize: nav ? nav.transferSize : null,
        paints,
      };
    })()
  `);

  const activeId = await chrome.js(`document.activeElement && document.activeElement.id`);
  const emailAttrs = await chrome.js(`
    (() => {
      const el = document.getElementById('auth-email');
      if (!el) return null;
      return { autocomplete: el.autocomplete, type: el.type, autofocus: el.hasAttribute('autofocus') };
    })()
  `);
  const passwordAttrs = await chrome.js(`
    (() => {
      const el = document.getElementById('auth-password');
      if (!el) return null;
      return { autocomplete: el.autocomplete, type: el.type };
    })()
  `);

  const cls = await chrome.js(`({ cls: window.__cls, entries: window.__clsEntries })`);

  results.timing = {
    navToFirstField_ms: tFirstField - t0,
    navToDomComplete_ms: tLoaded - t0,
    perf,
  };
  results.autofocus = { activeElementId: activeId, emailAttrs, passwordAttrs };
  results.cls = cls;

  await chrome.shot(`${OUT}/shots/a1-coldload-login.png`);

  // Resource list actually fetched (from CDP Network domain)
  const reqs = chrome.requests().map((r) => ({ method: r.method, url: r.url, status: r.status }));
  results.requests = reqs;

  writeFileSync(`${OUT}/a1-coldload.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
} finally {
  await chrome.close();
}
