import { open, detail, RECORDER, OUT } from "./j2_lib.mjs";
const chrome = await open("j2-dbg", 1280, 900);
try {
  await detail(chrome);
  await chrome.js(RECORDER);
  const info = await chrome.js(`(()=>{
    const r = (el)=> el? (({x,y,width,height})=>({x:Math.round(x),y:Math.round(y),w:Math.round(width),h:Math.round(height)}))(el.getBoundingClientRect()) : null;
    const v=document.querySelector('video');
    const cs = v && getComputedStyle(v);
    return {
      innerH: innerHeight, innerW: innerWidth,
      video: r(v), videoStyle: cs && {pos:cs.position, z:cs.zIndex, obj:cs.objectFit, w:cs.width, h:cs.height},
      fullscreen: !!document.fullscreenElement,
      stageWrap: r(document.querySelector('[class*="stageWrap"]')),
      stage: r(document.querySelector('[class*="stage"]')),
      header: r(document.querySelector('header')),
      scroller: r(window.__scroller),
      firstSeg: r(document.querySelector('[data-seg]')),
      elAtCenterOfScroller: (()=>{ const b=window.__scroller.getBoundingClientRect(); const el=document.elementFromPoint(b.x+40, b.y+40); return el? el.tagName+'.'+(el.className&&el.className.toString().slice(0,40)) : null })(),
      elAt: (()=>{ const el=document.elementFromPoint(200, 600); return el? el.tagName+'.'+(el.className&&el.className.toString().slice(0,40)) : null })(),
    };
  })()`);
  console.log(JSON.stringify(info, null, 1));
  await chrome.shot(`${OUT}/dbg-1280.png`);
} finally { await chrome.close(); }
