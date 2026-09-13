import { Chrome } from "./cdp.mjs";

const BASE = "http://127.0.0.1:8844";
const OUT = "./shots/cleanup";
const results = [];

async function main() {
  // ── 1) 会员：/ 与 /tasks/{id} ──────────────────────────────────────
  const member = await Chrome.launch({ name: "cleanup-member", width: 1440, height: 900 });
  try {
    await member.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
    await member.goto(`${BASE}/`);
    await member.shot(`${OUT}/workbench.png`);
    results.push(["/ 工作台", await member.js("document.querySelectorAll('[data-flip-id]').length")]);
    results.push(["/ 标题", await member.js("document.title")]);

    const taskId = await member.js(
      "(document.querySelector('[data-flip-id]')||{}).getAttribute ? document.querySelector('[data-flip-id]').getAttribute('data-flip-id') : ''",
    );
    results.push(["首个任务 id", taskId]);
    await member.goto(`${BASE}/tasks/${taskId}`);
    await member.shot(`${OUT}/detail.png`);
    results.push(["/tasks/{id} 标题", await member.js("document.title")]);
    results.push(["/tasks/{id} 有转录", await member.js("!!document.querySelector('[class*=transcript],[class*=Transcript]')")]);

    await member.goto(`${BASE}/login`);
    await member.shot(`${OUT}/login.png`);
    results.push(["/login 有表单", await member.js("!!document.querySelector('form')")]);

    results.push(["member console_errors", JSON.stringify(await member.console_errors())]);
  } finally {
    await member.close();
  }

  // ── 2) 站长：/admin ────────────────────────────────────────────────
  const owner = await Chrome.launch({ name: "cleanup-owner", width: 1440, height: 900 });
  try {
    await owner.login("owner@example.test", "probe-pass-12345", { baseUrl: BASE });
    await owner.goto(`${BASE}/admin`);
    await owner.shot(`${OUT}/admin.png`);
    results.push(["/admin 标题", await owner.js("document.title")]);
    results.push(["/admin 文本片段", await owner.js("document.body.innerText.slice(0,120).replace(/\\n/g,' | ')")]);
    results.push(["owner console_errors", JSON.stringify(await owner.console_errors())]);
  } finally {
    await owner.close();
  }

  for (const [k, v] of results) console.log(`${k.padEnd(26)} :: ${v}`);
}

main().catch((error) => {
  console.error("FAILED", error);
  process.exit(1);
});
