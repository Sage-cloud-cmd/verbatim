import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, delay } from "./j1_lib.mjs";
const chrome = await Chrome.launch({ name: "j1-login", width: 1280, height: 900 });
try {
  await chrome.viewport(1280, 900);
  await chrome.goto(`${BASE}/login`, "#auth-email");
  await delay(800);
  const r = await chrome.js(`
    (() => {
      const els = Array.from(document.querySelectorAll("input,button,a[href]")).filter(e=>e.offsetParent!==null);
      return els.map((e,i) => ({ dom: i, id: e.id||null, text: (e.getAttribute("aria-label")||e.textContent||e.placeholder||"").trim().slice(0,20), y: Math.round(e.getBoundingClientRect().top), x: Math.round(e.getBoundingClientRect().left), tabIndex: e.tabIndex }));
    })()
  `);
  console.log("登录页元素（DOM 顺序 / 视觉 y）:");
  for (const e of r) console.log(`   dom#${e.dom} y=${e.y} x=${e.x} tabIndex=${e.tabIndex} ${e.id||""} [${e.text}]`);
  await chrome.shot(`${SHOTS}/23-login.png`);
} finally { await chrome.close(); }
