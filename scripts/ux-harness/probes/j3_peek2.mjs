import { Chrome } from "./cdp.mjs";
const BASE="http://127.0.0.1:8854";
const UID="7c67b7cdc7074de880f99057cdd46e37";
const chrome = await Chrome.launch({ name:"j3peek", width:1280, height:900 });
try{
  await chrome.login("member-active-2@example.test","probe-pass-12345",{baseUrl:BASE});
  await chrome.js(`localStorage.setItem('vt_ai_config:${UID}', JSON.stringify({key:'sk-mock-probe', base_url:'http://lvh.me:8852/d3000/v1', model:'mock-gpt'})); 'ok'`);
  await chrome.goto(`${BASE}/tasks/probe-long-notes`,"load");
  for (const ms of [300, 1000, 2500, 5000]) {
    await new Promise(r=>setTimeout(r,ms===300?300:ms-300));
    console.log("["+ms+"ms] aside:", JSON.stringify(await chrome.js(`(()=>{const a=document.querySelector('[data-pane-role="aside"]'); return a? a.innerText.slice(0,300):'NO ASIDE';})()`)));
  }
}finally{await chrome.close();}
