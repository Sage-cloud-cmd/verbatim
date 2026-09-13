import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, delay } from "./j1_lib.mjs";
const chrome = await Chrome.launch({ name: "j1-cls", width: 1280, height: 900 });
try {
  await chrome.viewport(1280, 900);
  await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__cls = 0; window.__src = [];
    try { new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) {
      window.__cls += e.value;
      window.__src.push({ v:+e.value.toFixed(4), t:+e.startTime.toFixed(0), nodes: (e.sources||[]).map(s => (s.node ? (s.node.tagName||"") + "." + ((typeof s.node.className==="string"?s.node.className:"").split(" ")[0]) : "?") + " " + JSON.stringify([Math.round(s.previousRect.top), Math.round(s.currentRect.top)])) });
    } }).observe({type:"layout-shift", buffered:true}); } catch(e){}
    window.__sk = null;
    (function s(){ const el = document.querySelector("[aria-busy=true]"); if (el && window.__sk===null) window.__sk = { t: +performance.now().toFixed(0), h: Math.round(el.getBoundingClientRect().height) }; requestAnimationFrame(s); })();
  ` });
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.send("Network.emulateNetworkConditions", { offline:false, downloadThroughput:(1.6*1024*1024)/8, uploadThroughput:(0.75*1024*1024)/8, latency:300 });
  await chrome.goto(`${BASE}/`, "[data-testid=task-row]");
  await delay(3000);
  console.log(JSON.stringify(await chrome.js(`({ cls:+window.__cls.toFixed(4), src: window.__src, skeleton: window.__sk, listH: Math.round(document.querySelector("[class*=tasks]").getBoundingClientRect().height), rows: document.querySelectorAll("[data-testid=task-row]").length })`), null, 1));
  await chrome.shot(`${SHOTS}/24-cls.png`);
} finally { await chrome.close(); }
