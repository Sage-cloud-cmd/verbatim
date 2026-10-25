import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { ExtensionRelease } from "@verbatim/contract";
import { isNewerVersion } from "@verbatim/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../../api/client";
import { describeError, isApiError } from "../../../api/errors";
import { keys } from "../../../api/queries";
import { Icon, type IconName } from "../../../components/Icon";
import { markSessionExpired } from "../../../components/status";
import { toast } from "../../../components/toast";
import {
  browserGuideFor,
  oldFolderNote,
  updateIntro,
} from "../../../features/connect/browserGuide";
import { EnvNotice, StepsGuide, Troubles, TryIt } from "../../../features/connect/Guide";
import { useInstallGuideDrops } from "../../../features/library/FileDrop";
import { currentBrowser } from "../../../lib/browser";
import { type ExtensionPresence, pairExtension } from "../../../lib/extension";
import { useExtensionPresence, useExtensionRelease } from "../../../lib/useExtension";
import { useReducedMotion } from "../../../lib/useMediaQuery";
import { useTitle } from "../../../lib/useTitle";
import { createExtensionToken, extensionTokenName } from "./-pairing";
import "../../../features/connect/connect.css";

export const Route = createFileRoute("/_app/connect/extension")({
  component: ConnectExtensionPage,
});

/** Handing a fresh extension token to the extension. */
type Pair =
  | { kind: "idle" }
  | { kind: "token"; name: string }
  | { kind: "pairing" }
  | { kind: "done" }
  | { kind: "refused"; silent: boolean }
  | { kind: "limit" }
  | { kind: "failed"; message: string };

/**
 * What the page is showing. `blocked`: this browser cannot take the extension (and none answered).
 * `install` / `update`: steps, while the page keeps asking the extension until it shows up or
 * reports the latest version.
 */
type Mode =
  | { kind: "checking" }
  | { kind: "blocked" }
  | { kind: "install" }
  | { kind: "update"; from: string; to: string }
  | { kind: "connecting"; pair: Pair }
  | { kind: "failed"; pair: Pair }
  | { kind: "ready"; presence: ExtensionPresence };

const isOutdated = (presence: ExtensionPresence, release: ExtensionRelease | null | undefined) =>
  release ? isNewerVersion(release.version, presence.version) : false;

function ConnectExtensionPage() {
  useTitle("浏览器扩展");
  // The install package dropped here by mistake is told it goes onto the browser's extensions page.
  useInstallGuideDrops();
  const queryClient = useQueryClient();
  const reduced = useReducedMotion();
  const env = useMemo(currentBrowser, []);
  const canInstall = env.kind === "chromium";
  const release = useExtensionRelease();
  const releaseRef = useRef(release);
  releaseRef.current = release;
  // Keep asking while there is something to wait for: the extension appearing, or a newer
  // version being loaded over the installed one.
  // What it answered last time in this browser shows at once (lib/useExtension.ts); `live` once it
  // has answered this page.
  const { presence, live, recheck } = useExtensionPresence((p) =>
    p === null ? canInstall : isOutdated(p, releaseRef.current),
  );
  const [pair, setPair] = useState<Pair>({ kind: "idle" });
  const [rechecking, setRechecking] = useState(false);
  /** The page saw no extension at first: a later one was just installed here. */
  const [sawAbsent, setSawAbsent] = useState(false);
  /** The version the page first saw as out of date: once it is gone, the update happened. */
  const [oldVersion, setOldVersion] = useState<string | null>(null);
  const autoPaired = useRef(false);
  const outdated = presence ? isOutdated(presence, release) : false;

  useEffect(() => {
    if (presence === null) setSawAbsent(true);
    if (presence && outdated) setOldVersion((v) => v ?? presence.version);
  }, [presence, outdated]);

  const runPair = useCallback(async () => {
    const name = extensionTokenName(env);
    setPair({ kind: "token", name });
    let tokenId: string | null = null;
    try {
      const { created, replaced } = await createExtensionToken(api, name);
      tokenId = created.info.id;
      // A token went to make room: say which, in case another browser was still using it.
      if (replaced) toast.info(`扩展令牌已满 5 个，已自动删掉最久没用的「${replaced.name}」`);
      setPair({ kind: "pairing" });
      const ok = await pairExtension(created.token);
      if (ok) {
        setPair({ kind: "done" });
        void recheck();
        return;
      }
      setPair({ kind: "refused", silent: ok === null });
    } catch (e) {
      // Signed out meanwhile: the page stops and asks to sign in, as it does everywhere else.
      if (isApiError(e, "unauthorized")) markSessionExpired();
      setPair(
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
  }, [queryClient, recheck, env]);

  // Installed but not connected: connect straight away, once (pairing creates a token, so not
  // twice under StrictMode's double effects, nor again after a refusal: that waits for 重试).
  // Only on the extension's own word on this page: what it said last time may be out of date,
  // and a token made for an extension that is gone would be left unused.
  useEffect(() => {
    if (!live || !presence || presence.paired || autoPaired.current) return;
    autoPaired.current = true;
    void runPair();
  }, [live, presence, runPair]);

  const mode = modeOf({
    presence,
    live,
    release,
    pair,
    canInstall,
    outdated,
    pairPending: live && presence != null && !presence.paired && !autoPaired.current,
  });

  // The steps are long: once the extension shows up and they go away, bring the status into view.
  const waiting = mode.kind === "install" || mode.kind === "update";
  const wasWaiting = useRef(false);
  useEffect(() => {
    if (wasWaiting.current && !waiting) {
      window.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
    }
    wasWaiting.current = waiting;
  }, [waiting, reduced]);

  // A deliberate reconnect is its own story: what was installed or updated earlier no longer leads.
  function reconnect() {
    setSawAbsent(false);
    setOldVersion(null);
    void runPair();
  }

  async function manualCheck() {
    setRechecking(true);
    await recheck();
    setRechecking(false);
  }

  const view = describe(mode, { sawAbsent, oldVersion, release, justPaired: pair.kind === "done" });
  const stage0 = mode.kind === "update" ? "更新扩展" : "安装扩展";
  const { at, failed } = progress(mode);

  return (
    <main className="connect">
      <Link to="/settings" hash="connections" className="connect-back">
        <Icon name="chevron_left" />
        返回设置
      </Link>
      <h1>安装和连接浏览器扩展</h1>

      {mode.kind === "blocked" ? (
        <EnvNotice env={env} />
      ) : (
        <section className="connect-card" aria-live="polite">
          <ol className="connect-stages">
            {[stage0, "连接账号", "开始使用"].map((label, i) => (
              <li
                key={label}
                data-state={
                  i === failed ? "failed" : i < at ? "done" : i === at ? "current" : "todo"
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
            {mode.kind === "ready" && oldVersion && oldVersion !== mode.presence.version ? (
              <div className="note note-ok">
                <Icon name="check_circle" />
                <span className="note-text">{oldFolderNote(oldVersion)}</span>
              </div>
            ) : null}
          </div>

          {mode.kind === "ready" ? <TryIt env={env} /> : null}

          <div className="connect-actions">
            {mode.kind === "ready" ? (
              <>
                <button type="button" className="btn btn-gray" onClick={reconnect}>
                  重新连接
                </button>
                <Link to="/" className="btn btn-primary">
                  回到视频库
                </Link>
              </>
            ) : null}
            {mode.kind === "failed" && mode.pair.kind === "limit" ? (
              <Link to="/settings" hash="connections" className="btn btn-gray">
                去管理令牌
              </Link>
            ) : null}
            {mode.kind === "failed" ? (
              <button type="button" className="btn btn-primary" onClick={() => void runPair()}>
                重试
              </button>
            ) : null}
          </div>
        </section>
      )}

      {waiting ? (
        <>
          <StepsGuide
            env={env}
            release={release}
            update={mode.kind === "update" ? mode.from : null}
            onRecheck={() => void manualCheck()}
            rechecking={rechecking}
          />
          <Troubles browser={browserGuideFor(env.flavor)} />
        </>
      ) : null}
    </main>
  );
}

function modeOf({
  presence,
  live,
  release,
  pair,
  canInstall,
  outdated,
  pairPending,
}: {
  presence: ExtensionPresence | null | undefined;
  /** `presence` is the extension's word on this page, not what it said last time. */
  live: boolean;
  release: ExtensionRelease | null | undefined;
  pair: Pair;
  canInstall: boolean;
  outdated: boolean;
  /** Installed, not connected, and the automatic connect is about to start. */
  pairPending: boolean;
}): Mode {
  if (pair.kind === "token" || pair.kind === "pairing") return { kind: "connecting", pair };
  if (pair.kind === "refused" || pair.kind === "limit" || pair.kind === "failed")
    return { kind: "failed", pair };
  if (presence === null || (presence === undefined && !canInstall))
    return canInstall ? { kind: "install" } : { kind: "blocked" };
  if (presence === undefined) return { kind: "checking" };
  // Installed but not connected, last time: whether it still is decides what happens next (the
  // page connects it on its own), so that waits for the extension's word.
  if (!live && !presence.paired) return { kind: "checking" };
  if (pairPending) return { kind: "connecting", pair: { kind: "idle" } };
  if (outdated && release) return { kind: "update", from: presence.version, to: release.version };
  // Whether it is the latest is not known until the release info is in: wait rather than flip.
  if (release === undefined) return { kind: "checking" };
  return { kind: "ready", presence };
}

/** Which of the three stages the page is at, and which one failed (if any). */
function progress(mode: Mode): { at: number; failed: number | null } {
  switch (mode.kind) {
    case "checking":
    case "blocked":
    case "install":
    case "update":
      return { at: 0, failed: null };
    case "connecting":
      return { at: 1, failed: null };
    case "failed":
      return { at: 1, failed: 1 };
    case "ready":
      return { at: 3, failed: null };
  }
}

function describe(
  mode: Mode,
  {
    sawAbsent,
    oldVersion,
    release,
    justPaired,
  }: {
    sawAbsent: boolean;
    oldVersion: string | null;
    release: ExtensionRelease | null | undefined;
    justPaired: boolean;
  },
): { icon: IconName | null; tone: "on" | "mute" | "warn" | "error"; title: string; body: string } {
  switch (mode.kind) {
    case "checking":
    case "blocked":
      return {
        icon: null,
        tone: "on",
        title: "正在检测扩展…",
        body: "稍等一下，正在看这个浏览器里有没有装 Verbatim 扩展。",
      };
    case "install":
      return {
        icon: "extension_off",
        tone: "mute",
        title: "这个浏览器里还没有 Verbatim 扩展",
        body: "按下面的步骤装好，大约 2 分钟。装好后这个页面会自动连接，不用刷新。",
      };
    case "update":
      return {
        icon: "downloading",
        tone: "warn",
        title: `有新版本 ${mode.to}`,
        body: updateIntro(mode.from),
      };
    case "connecting":
      return mode.pair.kind === "pairing"
        ? {
            icon: null,
            tone: "on",
            title: "正在连接扩展…",
            body: "令牌已生成，正在交给扩展保存。",
          }
        : {
            icon: null,
            tone: "on",
            title: sawAbsent ? "装好了，正在连接…" : "正在连接扩展…",
            body: `会创建一个名为「${mode.pair.kind === "token" ? mode.pair.name : "浏览器扩展"}」的扩展令牌，自动交给扩展，不用手动复制。`,
          };
    case "failed":
      if (mode.pair.kind === "limit")
        return {
          icon: "error",
          tone: "error",
          title: "扩展令牌已经有 5 个了",
          body: "请先到设置里删掉不用的扩展令牌，再回来重试。",
        };
      if (mode.pair.kind === "refused")
        return {
          icon: "error",
          tone: "error",
          title: mode.pair.silent ? "扩展没有回应" : "扩展没有接受这次连接",
          body: "请确认扩展已启用后重试。刚才生成的令牌已自动删除，不会留下没用的凭据。",
        };
      return {
        icon: "error",
        tone: "error",
        title: "连接失败",
        body: mode.pair.kind === "failed" ? mode.pair.message : "请稍后重试。",
      };
    case "ready": {
      const { version } = mode.presence;
      const facts = `版本 ${version}${release ? " · 已是最新" : ""}`;
      const title =
        oldVersion && oldVersion !== version
          ? `已更新到 ${version}`
          : justPaired
            ? sawAbsent
              ? "装好了，也连接上了"
              : "连接成功"
            : "扩展已连接";
      return { icon: "check_circle", tone: "on", title, body: facts };
    }
  }
}
