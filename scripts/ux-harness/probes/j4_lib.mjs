// J4 手机端审计共用测量工具。只读页面，不改仓库。
export const BASE = "http://127.0.0.1:8864";
export const SHOTS = "/private/tmp/claude-501/-Users-adong-Documents-ToolsPackage-VideoTranscriber--claude-worktrees-videotranscriber-frontend-rebuild-d61e14/1159d9b3-a743-4f3b-bfe3-8e00740fe2f7/scratchpad/ux-audit/j4";

/** 页面里所有可交互元素的命中框，标出 <44 的。 */
export const TARGETS_JS = `
(() => {
  const sel = 'button,a[href],input,select,textarea,[role="button"],[role="tab"],[role="menuitem"],[tabindex]:not([tabindex="-1"])';
  const out = [];
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const label = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || el.id || '').trim().slice(0, 40);
    out.push({
      tag: el.tagName.toLowerCase(),
      cls: (el.className && typeof el.className === 'string' ? el.className : '').slice(0, 60),
      label,
      w: Math.round(r.width * 10) / 10,
      h: Math.round(r.height * 10) / 10,
      x: Math.round(r.left), y: Math.round(r.top),
      small: r.width < 44 || r.height < 44,
      inView: r.top >= 0 && r.bottom <= window.innerHeight,
      fs: cs.fontSize,
      ta: cs.touchAction,
    });
  }
  return out;
})()`;

/** 全局问题扫描：横向滚动、tap highlight、小字号、100vh、touch-action。 */
export const GLOBAL_JS = `
(() => {
  const de = document.documentElement;
  const overflow = [];
  const iw = window.innerWidth;
  for (const el of document.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0) continue;
    if (r.right > iw + 1 || r.left < -1) {
      const cs = getComputedStyle(el);
      if (cs.position === 'fixed' && r.width <= 1) continue;
      overflow.push({
        tag: el.tagName.toLowerCase(),
        cls: (typeof el.className === 'string' ? el.className : '').slice(0, 60),
        left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width),
        ovx: cs.overflowX,
      });
    }
  }
  // 小字号文字
  const tiny = [];
  const seen = new Set();
  for (const el of document.querySelectorAll('*')) {
    if (!el.childNodes.length) continue;
    let hasText = false;
    for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) hasText = true;
    if (!hasText) continue;
    const cs = getComputedStyle(el);
    const fs = parseFloat(cs.fontSize);
    if (fs < 13) {
      const k = el.tagName + '|' + (typeof el.className === 'string' ? el.className : '') + '|' + cs.fontSize;
      if (seen.has(k)) continue;
      seen.add(k);
      tiny.push({ tag: el.tagName.toLowerCase(), cls: (typeof el.className === 'string' ? el.className : '').slice(0,50), fs: cs.fontSize, text: el.textContent.trim().slice(0, 30) });
    }
  }
  // tap highlight
  const bodyCs = getComputedStyle(document.body);
  // 100vh 用法（查样式表原文）
  let vh100 = 0, dvh = 0, svh = 0;
  try {
    for (const ss of document.styleSheets) {
      let rules; try { rules = ss.cssRules; } catch { continue; }
      if (!rules) continue;
      for (const r of rules) {
        const t = r.cssText || '';
        if (/100vh/.test(t)) vh100++;
        if (/dvh/.test(t)) dvh++;
        if (/svh/.test(t)) svh++;
      }
    }
  } catch {}
  return {
    innerWidth: iw, innerHeight: window.innerHeight,
    scrollWidth: de.scrollWidth, scrollHeight: de.scrollHeight,
    bodyScrollWidth: document.body.scrollWidth,
    hOverflow: de.scrollWidth > iw,
    overflowEls: overflow.slice(0, 25),
    tiny: tiny.slice(0, 30),
    tapHighlight: bodyCs.webkitTapHighlightColor,
    userSelectBody: bodyCs.webkitUserSelect || bodyCs.userSelect,
    vh100Rules: vh100, dvhRules: dvh, svhRules: svh,
    pointerCoarse: matchMedia('(pointer: coarse)').matches,
    dpr: devicePixelRatio,
  };
})()`;

export function fmtTargets(list, { onlySmall = false } = {}) {
  const rows = onlySmall ? list.filter((t) => t.small) : list;
  return rows.map((t) => `  ${t.w}x${t.h} @(${t.x},${t.y}) ${t.small ? "SMALL" : "ok  "} ${t.tag} "${t.label}" fs=${t.fs} ta=${t.ta}`).join("\n");
}

/** 触屏模式下不能用 click()（鼠标事件被转触摸后可能不返回）：先关触屏登录，再开回来。 */
export async function mobileLogin(chrome, email, pass, { w = 375, h = 812 } = {}) {
  await chrome.viewport(w, h, true, false);
  await chrome.touch(false);
  await chrome.login(email, pass);
  await chrome.viewport(w, h, true, true);
}
