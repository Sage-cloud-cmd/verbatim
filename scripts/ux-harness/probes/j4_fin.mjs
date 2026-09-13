import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS, mobileLogin } from "./j4_lib.mjs";
const log=(...a)=>console.log(...a); const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const chrome = await Chrome.launch({ name:"j4-fin", width:375, height:812 });
try{
  await mobileLogin(chrome,"member-active-2@example.test","probe-pass-12345");
  for (const [w,h] of [[375,812],[390,844],[360,780]]) {
    await chrome.viewport(w,h,true,true);
    await chrome.goto(`${BASE}/`, "main"); await sleep(1100);
    log(`\n=== ${w}x${h} 工作台 Composer ===`);
    log(JSON.stringify(await chrome.js(`
      (()=>{const i=document.querySelector('input[aria-label="视频链接"]'); const r=i.getBoundingClientRect();
        const a=[...document.querySelectorAll('button')].find(b=>/选择文件/.test(b.textContent||'')); const ar=a.getBoundingClientRect();
        const field=i.closest('[class*="field"]'); const fr=field.getBoundingClientRect();
        // 占位文字能显示几个字
        const cs=getComputedStyle(i);
        const cv=document.createElement('canvas').getContext('2d'); cv.font=cs.fontSize+' '+cs.fontFamily;
        const phW=cv.measureText(i.placeholder).width;
        return {inputW:Math.round(r.width), fieldW:Math.round(fr.width), attachW:Math.round(ar.width),
          placeholder:i.placeholder, placeholderNeedsPx:Math.round(phW), truncated: phW>r.width-16,
          hOverflow: document.documentElement.scrollWidth>innerWidth,
          pills:[...document.querySelectorAll('button')].filter(b=>/^(全部|进行中|已完成|失败)/.test((b.textContent||'').trim())).map(b=>{const q=b.getBoundingClientRect();return{t:b.textContent.trim(),x:Math.round(q.left),y:Math.round(q.top),w:Math.round(q.width)}})};})()`), null, 1));
    if (w===360) await chrome.shot(`${SHOTS}/91-wb-360x780.png`);
    if (w===390) await chrome.shot(`${SHOTS}/92-wb-390x844.png`);
  }
  // 搜索输入命中区
  await chrome.viewport(375,812,true,true);
  await chrome.goto(`${BASE}/`, "main"); await sleep(1000);
  const sb = await chrome.js(`(()=>{const b=document.querySelector('button[aria-label*="搜索"]'); const r=b.getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};})()`);
  await chrome.tap(sb.x,sb.y); await sleep(700);
  log("\n=== 搜索弹层输入命中 ===");
  log(JSON.stringify(await chrome.js(`
    (()=>{const d=document.querySelector('[role="dialog"]'); const i=d.querySelector('input'); const r=i.getBoundingClientRect();
      const wrap=i.parentElement; const wr=wrap.getBoundingClientRect();
      // 点 wrapper 上下边缘会不会落到 input 上
      const topHit=document.elementFromPoint(Math.round(wr.left+wr.width/2), Math.round(wr.top+4));
      const close=d.querySelector('button[class*="close"],button[aria-label*="关闭"]');
      const cr=close?close.getBoundingClientRect():null;
      return {inputBox:{w:Math.round(r.width),h:Math.round(r.height),top:Math.round(r.top)},
        wrapBox:{w:Math.round(wr.width),h:Math.round(wr.height),top:Math.round(wr.top)},
        edgeHitTag: topHit?topHit.tagName+'.'+(typeof topHit.className==='string'?topHit.className.split(' ')[0]:''):null,
        closeVisual: cr?{w:Math.round(cr.width),h:Math.round(cr.height)}:null,
        scrimGapTop: Math.round(d.getBoundingClientRect().top), scrimGapBottom: Math.round(innerHeight-d.getBoundingClientRect().bottom)};})()`), null, 1));
} finally { await chrome.close(); }
