import { Chrome } from "./cdp.mjs";
const chrome = await Chrome.launch({ name: "j5-native-btn", width: 800, height: 600 });
try {
  await chrome.goto("data:text/html,<button id=b onclick=\"window.__clicked=(window.__clicked||0)+1\">Click me</button>", "#b");
  await chrome.js(`document.getElementById('b').focus()`);
  await chrome.key('Enter');
  await new Promise(r => setTimeout(r, 200));
  const count = await chrome.js(`window.__clicked || 0`);
  console.log("click count after Enter on native button:", count);

  // also test Space
  await chrome.key(' ');
  await new Promise(r => setTimeout(r, 200));
  const count2 = await chrome.js(`window.__clicked || 0`);
  console.log("click count after Space too:", count2);
} finally { await chrome.close(); }
