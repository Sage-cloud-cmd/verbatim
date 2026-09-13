// 一次性冒烟脚本：跑完所有 README 里承诺的验证项，截图落到 harness/smoke/。
// 用完这个文件本身会被删掉（不是长期资产），保留的是它生成的截图和这次跑通的证据。
import { Chrome } from "./cdp.mjs";

const BASE = "http://127.0.0.1:8814";
const SMOKE_DIR = new URL("./smoke/", import.meta.url).pathname;

function log(...args) {
  console.log("[smoke]", ...args);
}

async function main() {
  // ---- 1) 站长：/next 与 /next/admin 各一张 ----------------------------
  const owner = await Chrome.launch({ name: "smoke-owner", width: 1440, height: 900 });
  try {
    await owner.login("owner@example.test", "probe-pass-12345", { baseUrl: BASE });
    const afterLoginPath = await owner.js("location.pathname");
    log("owner 登录后路径:", afterLoginPath);
    await owner.goto(`${BASE}/next`, "body");
    await new Promise((r) => setTimeout(r, 500));
    await owner.shot(`${SMOKE_DIR}owner-next.png`);
    log("已截图 owner-next.png，console errors:", owner.console_errors());

    await owner.goto(`${BASE}/next/admin`, "body");
    await new Promise((r) => setTimeout(r, 500));
    await owner.shot(`${SMOKE_DIR}owner-next-admin.png`);
    log("已截图 owner-next-admin.png，console errors:", owner.console_errors());
  } finally {
    await owner.close();
  }

  // ---- 2) 会员：顶栏菜单 -> AI 设置弹窗 ----------------------------------
  const member = await Chrome.launch({ name: "smoke-member", width: 1440, height: 900 });
  try {
    await member.login("member-active-2@example.test", "probe-pass-12345", { baseUrl: BASE });
    const path = await member.js("location.pathname");
    log("member 登录后路径:", path);
    if (path !== "/next") {
      await member.goto(`${BASE}/next`, "body");
    }
    await new Promise((r) => setTimeout(r, 500));

    await member.click('button[aria-label="账号与设置"]');
    const menuBox = await member.findByText("AI 设置");
    log("找到「AI 设置」菜单项:", menuBox);
    if (!menuBox) throw new Error("顶栏菜单没有出现「AI 设置」——菜单可能没打开");
    await member.shot(`${SMOKE_DIR}member-topbar-menu.png`);

    await member.clickText("AI 设置");
    await new Promise((r) => setTimeout(r, 400));
    await member.shot(`${SMOKE_DIR}member-ai-settings-dialog.png`);
    log("已截图 member-ai-settings-dialog.png，console errors:", member.console_errors());

    // 关掉弹窗，回到干净状态，方便接下来复用同一个 tab。
    await member.key("Escape");
    await new Promise((r) => setTimeout(r, 300));

    // ---- 3) requests() 统计到 /api/tasks -------------------------------
    member.reset_requests();
    await member.goto(`${BASE}/next`, "body");
    await new Promise((r) => setTimeout(r, 800));
    const reqs = member.requests();
    const taskReqs = reqs.filter((r) => r.url.includes("/api/tasks"));
    log(`reload 后共 ${reqs.length} 个请求，其中 /api/tasks 相关 ${taskReqs.length} 个`);
    if (taskReqs.length === 0) {
      throw new Error("requests() 没有统计到任何 /api/tasks 请求");
    }
    log("样例:", taskReqs.slice(0, 3));

    // ---- 4) 暗色 emulate_media -------------------------------------------
    await member.emulate_media([{ name: "prefers-color-scheme", value: "dark" }]);
    await member.goto(`${BASE}/next`, "body");
    await new Promise((r) => setTimeout(r, 500));
    const colorScheme = await member.js("matchMedia('(prefers-color-scheme: dark)').matches");
    log("prefers-color-scheme: dark 生效？", colorScheme);
    await member.shot(`${SMOKE_DIR}member-next-dark.png`);
    if (!colorScheme) throw new Error("emulate_media 暗色没有生效");
    // 截图之外，再存一张浅色对照，证明确实是"暗色特意打开"而不是页面本来就这样。
    await member.emulate_media([{ name: "prefers-color-scheme", value: "light" }]);
    await member.goto(`${BASE}/next`, "body");
    await new Promise((r) => setTimeout(r, 500));
    await member.shot(`${SMOKE_DIR}member-next-light.png`);
    await member.emulate_media([{ name: "prefers-color-scheme", value: "dark" }]);

    // ---- 5) 触屏模拟 -------------------------------------------------------
    await member.touch(true);
    await member.viewport(390, 844, true, true);
    await member.goto(`${BASE}/next`, "body");
    await new Promise((r) => setTimeout(r, 500));
    const coarse = await member.js("matchMedia('(pointer: coarse)').matches");
    log("触屏模拟下 (pointer: coarse) 生效？", coarse);
    await member.shot(`${SMOKE_DIR}member-next-touch-mobile.png`);
    if (coarse !== true) throw new Error("触屏模拟没有让 (pointer: coarse) 变 true");

    log("console errors 汇总:", member.console_errors());
  } finally {
    await member.close();
  }

  log("全部通过。");
}

main().catch((err) => {
  console.error("[smoke] 失败:", err);
  process.exit(1);
});
