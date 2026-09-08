import { Chrome } from "./cdp.mjs";
import { BASE, delay } from "./j1_lib.mjs";
const chrome = await Chrome.launch({ name: "j1-stag", width: 1280, height: 900 });
try {
  await chrome.viewport(1280, 900);
  await chrome.send("Page.addScriptToEvaluateOnNewDocument", { source: `
    window.__anim = [];
    ["animationstart","animationend"].forEach(k => document.addEventListener(k, (e) => window.__anim.push([k, e.animationName, +performance.now().toFixed(0), (e.target.dataset||{}).flipId||""]), true));
    window.__op = [];
    (function s(){ const rows = document.querySelectorAll("[data-testid=task-row]"); if (rows.length) window.__op.push([+performance.now().toFixed(0), rows.length, +getComputedStyle(rows[rows.length-1]).opacity, rows[0].dataset.enter||"-"]); requestAnimationFrame(s); })();
  ` });
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  await chrome.goto(`${BASE}/`, "[data-testid=task-row]");
  await delay(3000);
  const r = await chrome.js(`({ anim: (window.__anim||[]).slice(0,40), enter: Array.from(document.querySelectorAll("[data-testid=task-row]")).map(x=>x.dataset.enter||"-"), stagger: getComputedStyle(document.querySelector("[class*=page]")).getPropertyValue("--wb-stagger"), op: (window.__op||[]).filter((x,i)=>i%3===0).slice(0,40) })`);
  console.log("data-enter:", JSON.stringify(r.enter), "stagger:", r.stagger);
  console.log("animations:", JSON.stringify(r.anim));
  console.log("最后一行 opacity 采样 (t, rows, opacity, row0-enter):", JSON.stringify(r.op.slice(0,25)));
} finally { await chrome.close(); }
