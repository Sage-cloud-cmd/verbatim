/** J2 公共工具：启动带自动播放许可的 Chrome、页面录制器、按键辅助。 */
import { Chrome } from "./cdp.mjs";
export const BASE = "http://127.0.0.1:8844";
export const OUT = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j2";

export async function open(name, w = 1280, h = 900) {
  const chrome = await Chrome.launch({
    name, width: w, height: h,
    extraArgs: ["--autoplay-policy=no-user-gesture-required", "--mute-audio"],
  });
  await chrome.viewport(w, h);
  await chrome.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
  return chrome;
}

export async function detail(chrome, task = "j2-video") {
  await chrome.goto(`${BASE}/tasks/${task}`, "[data-seg]");
  await chrome.js(`(async()=>{const v=document.querySelector('video'); if(!v) return; for(let i=0;i<200;i++){ if(v.readyState>=3) return; await new Promise(r=>setTimeout(r,25)); }})()`);
}

/** 真实按键（带 text，能触发 keypress / 输入）。 */
export async function press(chrome, { key, code, vk, text, modifiers = 0 }) {
  const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
  await chrome.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...base, ...(text ? { text } : {}) });
  await chrome.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}
export const SPACE = { key: " ", code: "Space", vk: 32, text: " " };
export const LEFT = { key: "ArrowLeft", code: "ArrowLeft", vk: 37 };
export const RIGHT = { key: "ArrowRight", code: "ArrowRight", vk: 39 };
export const ENTER = { key: "Enter", code: "Enter", vk: 13, text: "\r" };
export const ESC = { key: "Escape", code: "Escape", vk: 27 };
export const F2 = { key: "F2", code: "F2", vk: 113 };
export const DOWN = { key: "ArrowDown", code: "ArrowDown", vk: 40 };
export const UP = { key: "ArrowUp", code: "ArrowUp", vk: 38 };

/** 安装高频录制器：每一帧记录 currentTime / 高亮句 / 转录滚动位置。 */
export const RECORDER = `
window.__scroller = (() => {
  let el = document.querySelector('[data-seg]');
  while (el && el !== document.body) {
    const s = getComputedStyle(el);
    if (/(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 4) return el;
    el = el.parentElement;
  }
  return document.scrollingElement;
})();
window.__rec = [];
window.__recStop = null;
window.__recStart = () => {
  window.__rec = [];
  const v = document.querySelector('video');
  let raf = 0;
  const tick = () => {
    const a = document.querySelector('[data-seg][data-active="true"]');
    window.__rec.push({
      t: +performance.now().toFixed(1),
      ct: v ? +v.currentTime.toFixed(3) : -1,
      paused: v ? v.paused : null,
      seg: a ? +a.getAttribute('data-seg') : -1,
      sc: window.__scroller ? Math.round(window.__scroller.scrollTop) : -1,
    });
    raf = requestAnimationFrame(tick);
  };
  tick();
  window.__recStop = () => cancelAnimationFrame(raf);
  return true;
};
true;
`;

export function fmt(n, d = 0) { return n == null ? "?" : Number(n).toFixed(d); }
