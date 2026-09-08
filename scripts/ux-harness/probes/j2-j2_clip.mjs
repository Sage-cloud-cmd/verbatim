/** J2：正在播的那一句会不会被「折叠段落」裁掉。 */
import { writeFileSync } from "node:fs";
import { open, detail, RECORDER, OUT } from "./j2_lib.mjs";
const log=[]; const say=(...a)=>{const s=a.join(" ");log.push(s);console.log(s);};
const chrome = await open("j2-clip", 1280, 900);
try {
  await detail(chrome);
  await chrome.js(RECORDER);
  await chrome.js(`document.querySelector('video').pause()`);
  const stats = await chrome.js(`(()=>{
    const paras=[...document.querySelectorAll('[data-para]')];
    const collapsed=paras.filter(p=>p.getAttribute('data-collapsed')==='true');
    return { 段落总数: paras.length, 默认折叠的段落: collapsed.length, 折叠比例: Math.round(collapsed.length/paras.length*100)+'%',
      每段句数中位: (()=>{const c=paras.map(p=>p.querySelectorAll('[data-seg]').length).sort((a,b)=>a-b); return c[Math.floor(c.length/2)]})(),
      折叠段可见句数样本: collapsed.slice(0,3).map(p=>{const t=p.querySelector('[class*="text"]').getBoundingClientRect(); const segs=[...p.querySelectorAll('[data-seg]')];
        const vis=segs.filter(s=>{const rs=s.getClientRects(); return [...rs].some(r=>r.bottom<=t.bottom+1)}); return segs.length+' 句里露出 '+vis.length+' 句'}) };
  })()`);
  say(`## AG 段落折叠: ${JSON.stringify(stats, null, 0)}`);

  // 找一个被裁掉的句子，跳到它
  const target = await chrome.js(`(()=>{
    for (const p of document.querySelectorAll('[data-para][data-collapsed="true"]')) {
      const t = p.querySelector('[class*="text"]').getBoundingClientRect();
      const segs=[...p.querySelectorAll('[data-seg]')];
      for (const s of segs) { for (const r of s.getClientRects()) { if (r.top > t.bottom - 2) return { seg:+s.getAttribute('data-seg'), para:p.getAttribute('data-para'), segsInPara: segs.length }; } }
    }
    return null })()`);
  say(`  被裁在折叠区里的一句: ${JSON.stringify(target)}`);
  if (target) {
    await chrome.js(`(()=>{const v=document.querySelector('video'); v.currentTime=${target.seg}*1.2 + 0.3; v.play(); return true})()`);
    await new Promise(r=>setTimeout(r,1600));
    const res = await chrome.js(`(()=>{
      const a=document.querySelector('[data-seg][data-active="true"]');
      if(!a) return {active:null};
      const p=a.closest('[data-para]'); const txt=p.querySelector('[class*="text"]').getBoundingClientRect();
      const rs=[...a.getClientRects()];
      const scroller=window.__scroller.getBoundingClientRect();
      const insideClip = rs.some(r=>r.bottom<=txt.bottom+1);
      const inViewport = rs.some(r=>r.top>=scroller.top-1 && r.bottom<=scroller.bottom+1);
      return { active:+a.getAttribute('data-seg'), paraCollapsed: p.getAttribute('data-collapsed'),
        句子矩形: rs.map(r=>({top:Math.round(r.top),bottom:Math.round(r.bottom)})),
        段落可见文字底边: Math.round(txt.bottom), 在折叠可见区内: insideClip, 在滚动视口内: inViewport,
        滚动区: {top:Math.round(scroller.top), bottom:Math.round(scroller.bottom)} };
    })()`);
    say(`  播到这一句时: ${JSON.stringify(res)}`);
    await chrome.shot(`${OUT}/clipped-active.png`);
    await chrome.js(`document.querySelector('video').pause()`);
  }
  say("\n控制台错误: " + JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); writeFileSync(`${OUT}/j2-clip.log`, log.join("\n")); }
