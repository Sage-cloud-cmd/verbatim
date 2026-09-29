import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../../api/client";
import { describeError, isApiError } from "../../../api/errors";
import { keys } from "../../../api/queries";
import { type ExtensionPresence, pairExtension, pingExtension } from "../../../lib/extension";

export const Route = createFileRoute("/_app/connect/extension")({
  component: ConnectExtensionPage,
});

type Step =
  | { kind: "checking" }
  | { kind: "absent" }
  | { kind: "present"; presence: ExtensionPresence }
  | { kind: "pairing" }
  | { kind: "done" }
  | { kind: "failed"; message: string; limit?: boolean };

function ConnectExtensionPage() {
  const queryClient = useQueryClient();
  const [step, setStep] = useState<Step>({ kind: "checking" });
  const started = useRef(false);

  const pair = useCallback(async () => {
    setStep({ kind: "pairing" });
    let tokenId: string | null = null;
    try {
      const date = new Date().toLocaleDateString("zh-CN");
      const created = await api("createToken", {
        body: { name: `浏览器扩展 · ${date}`, kind: "extension" },
      });
      tokenId = created.info.id;
      const ok = await pairExtension(created.token);
      if (ok) {
        setStep({ kind: "done" });
        return;
      }
      setStep({
        kind: "failed",
        message:
          ok === null ? "扩展没有回应，请确认扩展已启用后重试。" : "扩展没有接受这次连接，请重试。",
      });
    } catch (e) {
      setStep({
        kind: "failed",
        message: describeError(e, {
          limit_reached: "扩展令牌已经有 5 个了，请先到设置里删掉不用的。",
        }),
        limit: isApiError(e, "limit_reached"),
      });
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

  return (
    <main className="page narrow">
      <h1>连接浏览器扩展</h1>
      {step.kind === "checking" ? <p>正在检测扩展…</p> : null}

      {step.kind === "absent" ? (
        <div className="card">
          <p>这个浏览器里没检测到 Verbatim 扩展。</p>
          <ol className="steps">
            <li>向站长获取 Verbatim 扩展安装包，解压到一个固定的文件夹。</li>
            <li>
              打开 <code>chrome://extensions</code>，开启右上角的「开发者模式」。
            </li>
            <li>点「加载已解压的扩展程序」，选择刚才的文件夹。</li>
            <li>回到这个页面，点下面的「重新检测」。</li>
          </ol>
          <button type="button" className="primary" onClick={() => void check(true)}>
            重新检测
          </button>
        </div>
      ) : null}

      {step.kind === "present" ? (
        <div className="card">
          <p>
            扩展已安装（{step.presence.version}）
            {step.presence.paired ? "，并且已经连接到这个账号。" : "。"}
          </p>
          {step.presence.paired ? (
            <p className="muted">重新连接会生成一个新的扩展令牌，旧令牌可以在设置里删除。</p>
          ) : null}
          <button type="button" className="primary" onClick={() => void pair()}>
            {step.presence.paired ? "重新连接" : "连接"}
          </button>
        </div>
      ) : null}

      {step.kind === "pairing" ? <p>正在连接扩展…</p> : null}

      {step.kind === "done" ? (
        <div className="card">
          <p className="note note-ok">
            连接成功。现在可以在抖音、小鹅通、YouTube 和 B 站的视频页面用扩展导入了。
          </p>
          <Link to="/">回到视频库</Link>
        </div>
      ) : null}

      {step.kind === "failed" ? (
        <div className="card">
          <p className="note note-error" role="alert">
            {step.message}
          </p>
          <div className="actions">
            {step.limit ? (
              <Link to="/settings" hash="tokens" className="button">
                去管理令牌
              </Link>
            ) : null}
            <button type="button" className="primary" onClick={() => void check(true)}>
              重试
            </button>
          </div>
        </div>
      ) : null}

      <p className="muted small-text">
        <Link to="/settings" hash="extension">
          返回设置
        </Link>
      </p>
    </main>
  );
}
