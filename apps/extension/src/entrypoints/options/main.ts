import { browser } from "wxt/browser";
import { originMatchPattern } from "../../config";
import type { Result } from "../../lib/api";
import { isBuiltInServer, normalizeServerOrigin } from "../../lib/origin";
import { ask } from "../../lib/runtime";
import { plausibleToken, readSettings, writeSettings } from "../../lib/settings";

const form = document.getElementById("form") as HTMLFormElement;
const serverInput = document.getElementById("server") as HTMLInputElement;
const tokenInput = document.getElementById("token") as HTMLInputElement;
const status = document.getElementById("status") as HTMLElement;
const connection = document.getElementById("connection") as HTMLElement;
const launcher = document.getElementById("launcher") as HTMLInputElement;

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

void load();
void ask({ type: "prefs_get" }).then((prefs) => {
  launcher.checked = prefs.launcher;
});
void checkConnection().catch(() => showConnection("检查连接时出错了。", "error"));
