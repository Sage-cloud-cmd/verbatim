import { writeFileSync } from "node:fs";
import { open, detail, RECORDER, OUT } from "./j2_lib.mjs";
const log=[]; const say=(...a)=>{const s=a.join(" ");log.push(s);console.log(s);};
const chrome = await open("j2-clip3", 1280, 900);
try {
  await detail(chrome);
  await chrome.js(RECORDER);
  await chrome.js(`document.querySelector('video').pause()`);
  const probe = `(()=>{
    const a=document.querySelector('[data-seg][data-active="true"]'); if(!a) return {active:null};
    const p=a.closest('[data-para]'); const txt=p.querySelector('[class*="text"]');
    const tr=txt.getBoundingClientRect(); const ar=a.getClientRects();
    const bottomMost=Math.max(...[...ar].map(r=>r.bottom));
    const visibleBottom = tr.top + txt.clientHeight;  // 折叠后 clientHeight = 6 行
    const segs=[...p.querySelectorAll('[data-seg]')];
    return { active:+a.getAttribute('data-seg'), 段内第几句: segs.indexOf(a)+1, 段共: segs.length,
      collapsed: p.getAttribute('data-collapsed'), 文字块clientHeight: Math.round(txt.clientHeight), 文字块scrollHeight: Math.round(txt.scrollHeight),
      句底相对文字块顶: Math.round(bottomMost-tr.top), 被折叠裁掉: (bottomMost-tr.top) > txt.clientHeight+1 };
  })()`;
  for (const at of [10, 13, 15]) {
    const t = await chrome.js(`(()=>{const ps=[...document.querySelectorAll('[data-para][data-collapsed="true"]')]; const p=ps[1]; const segs=[...p.querySelectorAll('[data-seg]')]; const s=segs[Math.min(${at}, segs.length-1)]; return {seg:+s.getAttribute('data-seg'), n:segs.length}})()`);
    await chrome.js(`(()=>{const v=document.querySelector('video'); v.currentTime=${t.seg}*1.2+0.4; v.play(); return true})()`);
    await new Promise(r=>setTimeout(r,1400));
    await chrome.js(`document.querySelector('video').pause()`);
    say(`  播到第 2 段的第 ${at+1} 句（#${t.seg}）: ${JSON.stringify(await chrome.js(probe))}`);
  }
  await chrome.shot(`${OUT}/clipped-active.png`);
} finally { await chrome.close(); writeFileSync(`${OUT}/j2-clip3.log`, log.join("\n")); }
