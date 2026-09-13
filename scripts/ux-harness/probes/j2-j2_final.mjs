/** J2 收尾：骨架对位、JS 分包、专注模式、分享动作反馈、seam 可视区间。 */
import { writeFileSync } from "node:fs";
import { Chrome } from "./cdp.mjs";
import { open, detail, RECORDER, OUT, press, ESC } from "./j2_lib.mjs";
const BASE="http://127.0.0.1:8844";
const log=[]; const say=(...a)=>{const s=a.join(" ");log.push(s);console.log(s);};
const chrome = await open("j2-final", 1280, 900);
try {
  say("## Y 骨架对位（限速 400ms/120KBps）");
  await chrome.send("Network.enable", {});
  await chrome.send("Page.enable", {});
  await chrome.send("Network.emulateNetworkConditions", { offline:false, latency:400, downloadThroughput:120*1024, uploadThroughput:60*1024 });
  await chrome.send("Network.clearBrowserCache", {});
  await chrome.goto(`${BASE}/tasks/j2-video`, false);
  const geom = `(() => {
    const r=(el)=>el?(({x,y,width,height})=>({x:Math.round(x),y:Math.round(y),w:Math.round(width),h:Math.round(height)}))(el.getBoundingClientRect()):null;
    const busy=[...document.querySelectorAll('[aria-busy="true"]')];
    return { busyCount: busy.length, busyBoxes: busy.map(r),
      firstSkelLine: r(document.querySelector('[class*="skeleton"]')),
      firstSeg: r(document.querySelector('[data-seg]')),
      firstPara: r(document.querySelector('[data-para]')),
      panelHead: r(document.querySelector('[class*="panelHead"]')),
      stage: r(document.querySelector('[class*="stageWrap"]')),
      title: (document.querySelector('h1')||{}).textContent };
  })()`;
  let skel=null;
  for (let i=0;i<900;i++){ const g=await chrome.js(geom).catch(()=>null); if (g && g.busyCount>0){ skel=g; break; } await new Promise(r=>setTimeout(r,15)); }
  if (skel) await chrome.shot(`${OUT}/cold-skeleton.png`);
  say(`  骨架期: ${JSON.stringify(skel)}`);
  await chrome.js(`(async()=>{for(let i=0;i<800;i++){ if(document.querySelectorAll('[data-seg]').length) return true; await new Promise(r=>setTimeout(r,20));} return false})()`);
  await new Promise(r=>setTimeout(r,400));
  const real = await chrome.js(geom);
  await chrome.shot(`${OUT}/cold-loaded.png`);
  say(`  内容期: ${JSON.stringify(real)}`);
  if (skel && skel.firstSkelLine && real.firstPara) {
    say(`  骨架首块 y=${skel.firstSkelLine.y} vs 真实首段 y=${real.firstPara.y} → 偏差 ${Math.abs(skel.firstSkelLine.y-real.firstPara.y)}px`);
    say(`  骨架面板头 y=${skel.panelHead?.y} vs 真实面板头 y=${real.panelHead?.y}；骨架画面 ${JSON.stringify(skel.stage)} vs 真实画面 ${JSON.stringify(real.stage)}`);
  }
  await chrome.send("Network.emulateNetworkConditions", { offline:false, latency:0, downloadThroughput:-1, uploadThroughput:-1 });

  say("\n## Z JS 分包");
  await chrome.goto(`${BASE}/tasks/j2-video`, "[data-seg]");
  await new Promise(r=>setTimeout(r,800));
  const res = await chrome.js(`(()=>performance.getEntriesByType('resource').map(r=>({n:r.name.split('/').pop(), kb:+((r.transferSize||r.encodedBodySize||0)/1024).toFixed(1), t:Math.round(r.responseEnd)})).sort((a,b)=>b.kb-a.kb).slice(0,14))()`);
  for (const r of res) say(`  ${r.kb.toString().padStart(7)}KB  ${r.n}  (responseEnd ${r.t}ms)`);

  say("\n## AA 专注模式（顶栏）");
  await chrome.js(RECORDER);
  const focusBtn = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/专注/.test(x.textContent||'')); const r=b.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),label:b.textContent.trim(),pressed:b.getAttribute('aria-pressed')}})()`);
  say(`  按钮: ${JSON.stringify(focusBtn)}`);
  const lw = () => chrome.js(`Math.round(document.querySelector('[data-pane-role="transcript"]').getBoundingClientRect().width)`);
  say(`  点前左栏 ${await lw()}px`);
  await chrome.clickAt(focusBtn.x, focusBtn.y);
  const steps=[];
  for (const ms of [50,120,250,400,600]) { await new Promise(r=>setTimeout(r, ms===50?50:ms-[50,120,250,400,600][steps.length-1])); steps.push(`${ms}ms:${await lw()}`); }
  say(`  收起过程: ${steps.join(", ")}（--dur-base 300ms 的 grid 过渡）`);
  await chrome.shot(`${OUT}/focus-mode.png`);
  await chrome.clickAt(focusBtn.x, focusBtn.y); await new Promise(r=>setTimeout(r,700));
  say(`  再点回来 左栏 ${await lw()}px`);

  say("\n## AB 分享 / 导出的反馈");
  await chrome.js(`window.__toasts=[]; new MutationObserver(()=>{for(const t of document.querySelectorAll('[role="status"],[role="alert"]')){const x=t.innerText.replace(/\\n+/g,' / ').trim(); if(x&&!window.__toasts.some(y=>y===x)) window.__toasts.push(x.slice(0,120));}}).observe(document.body,{subtree:true,childList:true,characterData:true}); true;`);
  const share = await chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>/分享/.test(x.textContent||'')); const r=b.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);
  const t0=Date.now();
  await chrome.clickAt(share.x, share.y); await new Promise(r=>setTimeout(r,350));
  const item = await chrome.js(`(()=>{const e=[...document.querySelectorAll('[role="menuitem"]')].find(x=>/复制页面链接/.test(x.textContent)); const r=e.getBoundingClientRect(); return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);
  await chrome.clickAt(item.x, item.y); await new Promise(r=>setTimeout(r,900));
  say(`  分享→复制页面链接 共 2 步，${Date.now()-t0}ms；提示 ${await chrome.js(`JSON.stringify(window.__toasts)`)}`);
  say(`  关菜单后焦点: ${await chrome.js(`document.activeElement.tagName+':'+((document.activeElement.textContent||document.activeElement.getAttribute('aria-label')||'').trim().slice(0,18))`)}`);

  say("\n## AC 接缝的「可视区间」到底有多大");
  const span = await chrome.js(`(()=>{
    const pane=document.querySelector('[data-pane-role="transcript"]');
    const paneH=pane.clientHeight;
    const v=document.querySelector('video');
    const natural = v.videoWidth&&v.videoHeight ? (v.getBoundingClientRect().width * v.videoHeight / v.videoWidth) : null;
    return { paneH, capMin: Math.round(paneH*0.20), capMax: Math.round(paneH*0.65),
      videoNaturalDisplayH: natural && Math.round(natural),
      pctWhereCapStopsMattering: natural ? Math.round(natural/paneH*100) : null };
  })()`);
  say(`  ${JSON.stringify(span)}`);
  say(`  ⇒ 接缝合法区间 20%–65%，但画面自然高度只到 ${span.pctWhereCapStopsMattering}%：往下拖过这个点之后画面一动不动（却仍在写偏好）`);

  say("\n控制台错误: " + JSON.stringify(chrome.console_errors()));
} finally { await chrome.close(); writeFileSync(`${OUT}/j2-final.log`, log.join("\n")); }
