import { writeFileSync } from "node:fs";
import { open, detail, RECORDER, OUT } from "./j2_lib.mjs";
const log=[]; const say=(...a)=>{const s=a.join(" ");log.push(s);console.log(s);};
const chrome = await open("j2-clip2", 1280, 900);
try {
  await detail(chrome);
  await chrome.js(RECORDER);
  await chrome.js(`document.querySelector('video').pause()`);
  // 取第 3 个折叠段的倒数第 2 句
  const t = await chrome.js(`(()=>{const ps=[...document.querySelectorAll('[data-para][data-collapsed="true"]')]; const p=ps[2]; const segs=[...p.querySelectorAll('[data-seg]')]; const s=segs[segs.length-2]; return {seg:+s.getAttribute('data-seg'), para:p.getAttribute('data-para'), n:segs.length}})()`);
  say(`## AH 播到折叠段的倒数第 2 句 (#${t.seg}，该段共 ${t.n} 句)`);
  await chrome.js(`(()=>{const v=document.querySelector('video'); v.currentTime=${t.seg}*1.2+0.4; v.play(); return true})()`);
  await new Promise(r=>setTimeout(r,2000));
  const res = await chrome.js(`(()=>{
    const a=document.querySelector('[data-seg][data-active="true"]'); if(!a) return {active:null};
    const p=a.closest('[data-para]'); const txt=p.querySelector('[class*="text"]').getBoundingClientRect(); const rs=[...a.getClientRects()];
    const sc=window.__scroller.getBoundingClientRect();
    return { active:+a.getAttribute('data-seg'), collapsed:p.getAttribute('data-collapsed'),
      句底: Math.round(Math.max(...rs.map(r=>r.bottom))), 段落可见文字底: Math.round(txt.bottom),
      被裁掉: Math.max(...rs.map(r=>r.bottom)) > txt.bottom + 1,
      在视口内: rs.some(r=>r.top>=sc.top-1&&r.bottom<=sc.bottom+1),
      不透明度: getComputedStyle(a).opacity };
  })()`);
  say(`  ${JSON.stringify(res)}`);
  await chrome.shot(`${OUT}/clipped-active.png`);
  // 段落可见区的遮罩：最后一行是不是渐隐
  say(`  折叠段的 mask: ${await chrome.js(`(()=>{const p=document.querySelector('[data-para][data-collapsed="true"] [class*="text"]'); const s=getComputedStyle(p); return JSON.stringify({maxH:s.maxHeight, mask:(s.webkitMaskImage||s.maskImage||'').slice(0,60)})})()`)}`);
  await chrome.js(`document.querySelector('video').pause()`);
} finally { await chrome.close(); writeFileSync(`${OUT}/j2-clip2.log`, log.join("\n")); }
