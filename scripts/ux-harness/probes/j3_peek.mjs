import { Chrome } from "./cdp.mjs";
const BASE="http://127.0.0.1:8854";
const chrome = await Chrome.launch({ name:"j3peek", width:1280, height:900 });
try{
  await chrome.login("member-active-2@example.test","probe-pass-12345",{baseUrl:BASE});
  await chrome.goto(`${BASE}/tasks/${process.argv[2]||'probe-long-notes'}`,"load");
  await new Promise(r=>setTimeout(r,1500));
  console.log(await chrome.js(`document.body.innerText.slice(0,1200)`));
  console.log("ERR", JSON.stringify(chrome.console_errors()));
}finally{await chrome.close();}
