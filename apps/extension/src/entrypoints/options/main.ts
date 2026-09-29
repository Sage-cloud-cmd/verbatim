import { browser } from "wxt/browser";
import { originMatchPattern } from "../../config";
import { isBuiltInServer, normalizeServerOrigin } from "../../lib/origin";
import { ask } from "../../lib/runtime";
import { plausibleToken, readSettings, writeSettings } from "../../lib/settings";

const form = document.getElementById("form") as HTMLFormElement;
const serverInput = document.getElementById("server") as HTMLInputElement;
const tokenInput = document.getElementById("token") as HTMLInputElement;
const status = document.getElementById("status") as HTMLElement;

function say(text: string, error = false): void {
  status.textContent = text;
  status.className = error ? "error" : "muted";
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
  })();
});

document.getElementById("verify")?.addEventListener("click", async () => {
  say("正在测试…");
  const result = await ask({ type: "verify_connection" });
  say(result.ok ? "连接正常，令牌有效。" : result.message, !result.ok);
});

document.getElementById("disconnect")?.addEventListener("click", async () => {
  const current = await readSettings();
  await writeSettings({ serverOrigin: current.serverOrigin, token: "" });
  await load();
  say("已断开：令牌已从扩展里删除。");
});

void load();
