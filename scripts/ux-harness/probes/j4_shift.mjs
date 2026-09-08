import { Chrome } from "./cdp.mjs";
import { BASE, SHOTS } from "./j4_lib.mjs";
const log=(...a)=>console.log(...a); const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const chrome = await Chrome.launch({ name:"j4-shift", width:375, height:812 });
try{
  await chrome.viewport(375,812,true,true);
  await chrome.goto(`${BASE}/login`, "#auth-email"); await sleep(400);
  const sub=()=>chrome.js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.type==='submit'); const r=b.getBoundingClientRect(); return {top:Math.round(r.top),bottom:Math.round(r.bottom)};})()`);
  const before = await sub();
  await chrome.type("#auth-email","member-active-2@example.test");
  await chrome.type("#auth-password","wrong-password-000");
  const mid = await sub();
  await chrome.js(`document.querySelector('#auth-password').focus()`);
  await chrome.key("Enter");
  for(let i=0;i<80;i++){ if(await chrome.js(`!!document.querySelector('[class*="message"]')`)) break; await sleep(80); }
  await sleep(300);
  const after = await sub();
  log("提交按钮 top：空表单", before.top, "→ 填完", mid.top, "→ 报错后", after.top, " 位移", after.top-mid.top, "px");
  log("错误行:", JSON.stringify(await chrome.js(`(()=>{const m=document.querySelector('[class*="message"]'); const r=m.getBoundingClientRect(); return {top:Math.round(r.top),h:Math.round(r.height),role:m.getAttribute('role')};})()`)));

  // 390 composer
  await chrome.viewport(390,844,true,false); await chrome.touch(false);
  await chrome.login("member-active-2@example.test","probe-pass-12345");
  await chrome.viewport(390,844,true,true);
  await chrome.goto(`${BASE}/`,"main"); await sleep(1000);
  log("390 composer:", JSON.stringify(await chrome.js(`
    (()=>{const i=document.querySelector('input[aria-label="视频链接"]'); const r=i.getBoundingClientRect(); return {inputW:Math.round(r.width)};})()`)));
} finally { await chrome.close(); }
