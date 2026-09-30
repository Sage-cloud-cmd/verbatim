import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../../api/client";
import { describeError, isApiError } from "../../../api/errors";
import { keys } from "../../../api/queries";
import { Icon, type IconName } from "../../../components/Icon";
import { type ExtensionPresence, pairExtension, pingExtension } from "../../../lib/extension";
import "../../../features/settings/connect.css";

export const Route = createFileRoute("/_app/connect/extension")({
  component: ConnectExtensionPage,
});

type Step =
  | { kind: "checking" }
  | { kind: "absent" }
  | { kind: "present"; presence: ExtensionPresence }
  | { kind: "token"; name: string }
  | { kind: "pairing" }
  | { kind: "done" }
  | { kind: "refused"; silent: boolean }
  | { kind: "limit" }
  | { kind: "failed"; message: string };

const stages = ["检测扩展", "生成令牌", "交给扩展"] as const;

/** Which of the three stages the page is at, and which one failed (if any). */
function progress(step: Step): { at: number; failed: number | null } {
  switch (step.kind) {
    case "checking":
      return { at: 0, failed: null };
    case "absent":
      return { at: 0, failed: 0 };
    case "present":
    case "token":
      return { at: 1, failed: null };
    case "limit":
    case "failed":
      return { at: 1, failed: 1 };
    case "pairing":
      return { at: 2, failed: null };
    case "refused":
      return { at: 2, failed: 2 };
    case "done":
      return { at: 3, failed: null };
  }
}

function ConnectExtensionPage() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>({ kind: "checking" });
  const started = useRef(false);

  const pair = useCallback(async () => {
    const name = `浏览器扩展 · ${new Date().toLocaleDateString("zh-CN")}`;
    setStep({ kind: "token", name });
    let tokenId: string | null = null;
    try {
      const created = await api("createToken", { body: { name, kind: "extension" } });
      tokenId = created.info.id;
      setStep({ kind: "pairing" });
      const ok = await pairExtension(created.token);
      if (ok) {
        setStep({ kind: "done" });
        return;
      }
      setStep({ kind: "refused", silent: ok === null });
    } catch (e) {
      setStep(
        isApiError(e, "limit_reached")
          ? { kind: "limit" }
          : { kind: "failed", message: describeError(e) },
      );
      return;
    } finally {
      void queryClient.invalidateQueries({ queryKey: keys.tokens });
    }
    // The extension did not take the token: do not leave an unused credential behind.
    if (tokenId) await api("deleteToken", { params: { id: tokenId } }).catch(() => undefined);
    void queryClient.invalidateQueries({ queryKey: keys.tokens });
  }, [queryClient]);

  const check = useCallback(
    async (autoPair: boolean) => {
      setStep({ kind: "checking" });
      const presence = await pingExtension();
      if (!presence) {
        setStep({ kind: "absent" });
        return;
      }
      setStep({ kind: "present", presence });
      // Not paired yet: connect straight away.
      if (!presence.paired && autoPair) await pair();
    },
    [pair],
  );

  useEffect(() => {
    // Once, even under StrictMode's double effects: pairing creates a token.
    if (started.current) return;
    started.current = true;
    void check(true);
  }, [check]);

  const { at, failed } = progress(step);
  const view = describe(step);

  return (
    <main className="connect">
      <Link to="/settings" hash="connections" className="connect-back">
        <Icon name="chevron_left" />
        返回设置
      </Link>
      <h1>连接浏览器扩展</h1>
      <section className="connect-card" aria-live="polite">
        <ol className="connect-stages">
          {stages.map((label, i) => (
            <li
              key={label}
              data-state={
                i === failed
                  ? "failed"
                  : i < at || step.kind === "done"
                    ? "done"
                    : i === at
                      ? "current"
                      : "todo"
              }
            >
              <span />
              {label}
            </li>
          ))}
        </ol>

        <div className="connect-body">
          <span className="connect-icon" data-tone={view.tone}>
            {view.icon ? <Icon name={view.icon} /> : <span className="connect-spinner" />}
          </span>
          <h2>{view.title}</h2>
          <p>{view.body}</p>
        </div>

        {step.kind === "absent" ? (
          <ol className="connect-install">
            <li>向站长获取 Verbatim 扩展安装包，解压到一个固定的文件夹。</li>
            <li>
              打开 <code>chrome://extensions</code>，开启右上角的「开发者模式」。
            </li>
            <li>点「加载已解压的扩展程序」，选择刚才的文件夹。</li>
            <li>回到这个页面，点下面的「重新检测」。</li>
          </ol>
        ) : null}

        <div className="connect-actions">
          {step.kind === "done" ? (
            <>
              <Link to="/" className="btn btn-gray">
                回到视频库
              </Link>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void navigate({ to: "/settings", hash: "connections" })}
              >
                完成
              </button>
            </>
          ) : null}
          {step.kind === "limit" ? (
            <Link to="/settings" hash="connections" className="btn btn-gray">
              去管理令牌
            </Link>
          ) : null}
          {step.kind === "absent" ? (
            <button type="button" className="btn btn-primary" onClick={() => void check(true)}>
              重新检测
            </button>
          ) : null}
          {step.kind === "present" ? (
            <button type="button" className="btn btn-primary" onClick={() => void pair()}>
              {step.presence.paired ? "重新连接" : "连接"}
            </button>
          ) : null}
          {step.kind === "refused" || step.kind === "limit" || step.kind === "failed" ? (
            <button type="button" className="btn btn-primary" onClick={() => void check(true)}>
              重试
            </button>
          ) : null}
        </div>
      </section>
    </main>
  );
}

function describe(step: Step): {
  icon: IconName | null;
  tone: "on" | "mute" | "error";
  title: string;
  body: string;
} {
  switch (step.kind) {
    case "checking":
      return {
        icon: null,
        tone: "on",
        title: "正在检测扩展…",
        body: "稍等一下，正在看这个浏览器里有没有装 Verbatim 扩展。",
      };
    case "absent":
      return {
        icon: "extension_off",
        tone: "mute",
        title: "这个浏览器里没检测到 Verbatim 扩展",
        body: "按下面四步装好扩展，再回来点「重新检测」。",
      };
    case "present":
      return step.presence.paired
        ? {
            icon: "extension",
            tone: "on",
            title: `扩展已安装（${step.presence.version}），已经连接到这个账号`,
            body: "重新连接会生成一个新的扩展令牌，旧令牌可以在设置里删除。",
          }
        : {
            icon: "extension",
            tone: "on",
            title: `扩展已安装（${step.presence.version}）`,
            body: "点「连接」会自动生成一个扩展令牌并交给扩展，不用手动复制。",
          };
    case "token":
      return {
        icon: null,
        tone: "on",
        title: "正在生成令牌…",
        body: `会创建一个名为「${step.name}」的令牌。`,
      };
    case "pairing":
      return {
        icon: null,
        tone: "on",
        title: "正在连接扩展…",
        body: "令牌已生成，正在交给扩展保存。",
      };
    case "done":
      return {
        icon: "check_circle",
        tone: "on",
        title: "连接成功",
        body: "现在可以在抖音、小鹅通、YouTube 和 B 站的视频页面用扩展导入了。",
      };
    case "refused":
      return {
        icon: "error",
        tone: "error",
        title: step.silent ? "扩展没有回应" : "扩展没有接受这次连接",
        body: "请确认扩展已启用后重试。刚才生成的令牌已自动删除，不会留下没用的凭据。",
      };
    case "limit":
      return {
        icon: "error",
        tone: "error",
        title: "扩展令牌已经有 5 个了",
        body: "请先到设置里删掉不用的扩展令牌，再回来重试。",
      };
    case "failed":
      return { icon: "error", tone: "error", title: "连接失败", body: step.message };
  }
}
