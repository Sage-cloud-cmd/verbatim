import { browser } from "wxt/browser";
import { CONNECT_PATH, originMatchPattern } from "../../config";
import type { Result } from "../../lib/api";
import { isBuiltInServer, normalizeServerOrigin } from "../../lib/origin";
import { ask } from "../../lib/runtime";
import { plausibleToken, readSettings, writeSettings } from "../../lib/settings";
import type { UpdateStatus } from "../../lib/update";

const form = document.getElementById("form") as HTMLFormElement;
const serverInput = document.getElementById("server") as HTMLInputElement;
const tokenInput = document.getElementById("token") as HTMLInputElement;
const status = document.getElementById("status") as HTMLElement;
const connection = document.getElementById("connection") as HTMLElement;
const launcher = document.getElementById("launcher") as HTMLInputElement;
const installed = document.getElementById("installed") as HTMLElement;
const release = document.getElementById("release") as HTMLElement;
const checkUpdate = document.getElementById("check-update") as HTMLButtonElement;
const howUpdate = document.getElementById("how-update") as HTMLButtonElement;

function say(text: string, error = false): void {
  status.textContent = text;
  status.className = error ? "error" : "muted";
}

function showConnection(text: string, tone: "ok" | "error" | "plain"): void {
  connection.textContent = text;
  connection.dataset.tone = tone;
}

/**
 * The connection as it stands, checked against the server whenever the page loads or saves.
 * Null when there is no token to check.
 */
async function checkConnection(): Promise<Result<null> | null> {
  const settings = await readSettings();
  const host = settings.serverOrigin.replace(/^https?:\/\//, "");
  if (!settings.token) {
    showConnection(`还没有连接（服务器 ${host}）`, "plain");
    return null;
  }
  showConnection("正在检查连接…", "plain");
  const result = await ask({ type: "verify_connection" });
  if (result.ok) showConnection(`已连接 ${host}`, "ok");
  else showConnection(result.message, "error");
  return result;
}

async function load(): Promise<void> {
  const settings = await readSettings();
  serverInput.value = settings.serverOrigin;
  tokenInput.value = "";
  say(settings.token ? "已保存令牌。" : "还没有令牌。");
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const origin = normalizeServerOrigin(serverInput.value);
  if (!origin) {
    say("服务器地址要以 https:// 开头（本机可以用 http://localhost）。", true);
    return;
  }
  const token = tokenInput.value.trim();
  if (token && !plausibleToken(token)) {
    say("这看起来不像令牌：请从 Verbatim 设置页完整复制。", true);
    return;
  }
  // The permission prompt must open inside the click itself, before anything is awaited.
  const granted = isBuiltInServer(origin)
    ? Promise.resolve(true)
    : browser.permissions.request({ origins: [originMatchPattern(origin)] });
  void (async () => {
    if (!(await granted)) {
      say("没有得到访问这个服务器的权限，设置没有保存。", true);
      return;
    }
    const current = await readSettings();
    // A token belongs to one server: switching servers without a new token clears it.
    const nextToken = token || (origin === current.serverOrigin ? current.token : "");
    await writeSettings({ serverOrigin: origin, token: nextToken });
    await load();
    say(nextToken ? "已保存。" : "已保存服务器地址，还需要令牌。");
    await checkConnection();
  })();
});

document.getElementById("verify")?.addEventListener("click", async () => {
  say("正在测试…");
  const result = await checkConnection();
  if (!result) say("还没有令牌，没法测试。", true);
  else say(result.ok ? "连接正常，令牌有效。" : result.message, !result.ok);
});

document.getElementById("disconnect")?.addEventListener("click", async () => {
  const current = await readSettings();
  await writeSettings({ serverOrigin: current.serverOrigin, token: "" });
  await load();
  say("已断开：令牌已从扩展里删除。");
  await checkConnection();
});

// Through the background, which checks the value and tells open video pages.
launcher.addEventListener("change", async () => {
  const prefs = await ask({ type: "prefs_set", prefs: { launcher: launcher.checked } });
  launcher.checked = prefs.launcher;
});

// ---------------------------------------------------------------- version

function when(iso: string): string {
  return new Date(iso).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function releaseLine(status: UpdateStatus): [string, "new" | "error" | "plain"] {
  if (status.available && status.latest) return [`最新版本 ${status.latest}，可以更新了`, "new"];
  if (status.checkedAt === null) return ["还没检查过", "plain"];
  if (status.failed) return [`检查失败（${when(status.checkedAt)}），过一会儿再试`, "error"];
  return [`已是最新（${when(status.checkedAt)} 检查）`, "plain"];
}

function showRelease(status: UpdateStatus): void {
  installed.textContent = `当前版本 ${status.installed}`;
  const [text, tone] = releaseLine(status);
  release.textContent = text;
  release.dataset.tone = tone;
  howUpdate.className = status.available ? "primary" : "quiet";
}

checkUpdate.addEventListener("click", async () => {
  checkUpdate.disabled = true;
  release.textContent = "正在检查…";
  release.dataset.tone = "plain";
  try {
    showRelease(await ask({ type: "update_check" }));
  } catch {
    release.textContent = "检查更新时出错了。";
    release.dataset.tone = "error";
  } finally {
    checkUpdate.disabled = false;
  }
});

// The site's install page says how: download the new zip, replace the folder, reload.
howUpdate.addEventListener("click", async () => {
  const { serverOrigin } = await readSettings();
  void browser.tabs.create({ url: `${serverOrigin}${CONNECT_PATH}` });
});

installed.textContent = `当前版本 ${browser.runtime.getManifest().version}`;

void load();
void ask({ type: "update_status" })
  .then(showRelease)
  .catch(() => undefined);
void ask({ type: "prefs_get" }).then((prefs) => {
  launcher.checked = prefs.launcher;
});
void checkConnection().catch(() => showConnection("检查连接时出错了。", "error"));
