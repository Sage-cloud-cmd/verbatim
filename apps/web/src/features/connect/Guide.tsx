// The parts of the install page that explain: the numbered install and update steps, what to tell
// a browser that cannot take the extension, 「试一试」 and 「遇到问题」. Words come from browserGuide.ts.
import { Link } from "@tanstack/react-router";
import type { ExtensionRelease } from "@verbatim/contract";
import { type ReactNode, useId, useState } from "react";
import { CopyButton } from "../../components/CopyButton";
import { Icon } from "../../components/Icon";
import type { BrowserEnv } from "../../lib/browser";
import { releaseFolder, releaseLabel } from "../../lib/useExtension";
import {
  type BrowserGuide,
  browserDownloads,
  browserGuideFor,
  envNotice,
  folderFallback,
  type GuideStep,
  installSteps,
  osGuides,
  otherChromiumNote,
  troubles,
  tryIt,
  updateSteps,
} from "./browserGuide";
import { AddressSchematic, DevModeSchematic, DropSchematic, LoadSchematic } from "./Schematics";

/** The page's own address, to open it again in a browser that can install the extension. */
const pageLink = () => `${window.location.origin}/connect/extension`;

/**
 * Install (or update) steps, all visible. The current one is tinted: it moves on when the person
 * downloads the zip or copies the extensions page's address; what happens on that page itself the
 * install page only learns when the extension answers. Under the drop step, collapsed, the
 * unzip-and-load-the-folder way for when dropping does nothing.
 */
export function StepsGuide({
  env,
  release,
  update,
  onRecheck,
  rechecking,
}: {
  env: BrowserEnv;
  /** undefined while loading, null when the site has no release to offer. */
  release: ExtensionRelease | null | undefined;
  /** Updating from this installed version, instead of installing. */
  update: string | null;
  onRecheck: () => void;
  rechecking: boolean;
}) {
  const headingId = useId();
  const [reached, setReached] = useState(0);
  const reach = (index: number) => setReached((at) => Math.max(at, index));
  const browser = browserGuideFor(env.flavor);
  const os = osGuides[env.os];
  const folder = release ? releaseFolder(release) : "verbatim-extension";
  const context = { browser, os, zip: `${folder}.zip`, folder };
  const steps = update ? updateSteps(context, update) : installSteps(context);
  const fallback = folderFallback(context);

  function extra(step: GuideStep, index: number): ReactNode {
    switch (step.key) {
      case "download":
        if (release === undefined) return <p className="guide-hint">正在获取安装包…</p>;
        if (release === null)
          return (
            <p className="note note-warn">
              <Icon name="warning" />
              <span className="note-text">安装包暂时拿不到，请联系管理员。</span>
            </p>
          );
        return (
          <a
            className="btn btn-primary guide-download"
            href={release.file}
            download
            onClick={() => reach(index + 1)}
          >
            <Icon name="download" />
            {update ? "下载新版" : "下载扩展"} · {releaseLabel(release)}
          </a>
        );
      case "open":
        return (
          <>
            <div className="copy-row">
              <code>{browser.address}</code>
              <CopyButton
                text={browser.address}
                toastText="已复制，粘贴到新标签页的地址栏，按回车"
                onCopied={() => reach(index + 1)}
              />
            </div>
            <AddressSchematic browser={browser} />
          </>
        );
      case "devmode":
        return <DevModeSchematic browser={browser} />;
      case "drop":
        return (
          <>
            <DropSchematic browser={browser} />
            <details className="guide-fallback">
              <summary>
                <span>拖进去没反应？</span>
                <Icon name="expand_more" className="guide-fallback-caret" />
              </summary>
              <p>换一种装法：</p>
              <ol>
                {fallback.steps.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ol>
              <p className="guide-hint">{fallback.hint}</p>
              <LoadSchematic browser={browser} />
            </details>
          </>
        );
      case "wait":
        return (
          <div className="guide-live">
            <span className="spinner small" aria-hidden="true" />
            <span>{update ? "正在等新版本…" : "正在等扩展出现…"}</span>
            <button
              type="button"
              className="btn btn-gray btn-sm"
              onClick={onRecheck}
              disabled={rechecking}
            >
              {rechecking ? "检测中…" : "重新检测"}
            </button>
          </div>
        );
      default:
        return null;
    }
  }

  return (
    <section className="connect-card connect-guide" aria-labelledby={headingId}>
      <div className="guide-head">
        <h2 id={headingId}>{update ? "更新步骤" : "安装步骤"}</h2>
        <span>{update ? "约 1 分钟" : "约 2 分钟"}</span>
      </div>
      {env.flavor === "other" ? (
        <p className="note note-warn">
          <Icon name="info" />
          <span className="note-text">{otherChromiumNote(env.name)}</span>
        </p>
      ) : null}
      <ol className="guide">
        {steps.map((step, i) => {
          const state = i < reached ? "done" : i === reached ? "current" : "todo";
          return (
            <li
              key={step.key}
              className="guide-step"
              data-state={state}
              aria-current={state === "current" ? "step" : undefined}
            >
              <span className="guide-num" aria-hidden="true">
                {state === "done" ? <Icon name="check" /> : i + 1}
              </span>
              <div className="guide-body">
                <h3>{step.title}</h3>
                <p>{step.body}</p>
                {step.hint ? <p className="guide-hint">{step.hint}</p> : null}
                {step.warn ? (
                  <p className="note note-warn">
                    <Icon name="warning" />
                    <span className="note-text">{step.warn}</span>
                  </p>
                ) : null}
                {extra(step, i)}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** A browser that cannot take the extension: say so, and help reopen this page where it can. */
export function EnvNotice({ env }: { env: BrowserEnv }) {
  const notice = envNotice(env);
  const link = pageLink();
  const onPhone = env.mobile;
  return (
    <section className="connect-card">
      <div className="connect-body">
        <span className="connect-icon" data-tone="mute">
          <Icon name={notice.icon} />
        </span>
        <h2>{notice.title}</h2>
        <p>{notice.body}</p>
      </div>
      <p className="connect-url">{link}</p>
      <div className="connect-actions">
        {env.kind === "unsupported"
          ? browserDownloads.map((d, i) => (
              <a
                key={d.url}
                className={i === 0 ? "btn btn-primary" : "btn btn-gray"}
                href={d.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {d.label}
                <Icon name="open_in_new" />
              </a>
            ))
          : null}
        <CopyButton
          text={link}
          label="复制链接"
          toastText={
            onPhone
              ? "链接已复制，发到电脑上用 Chrome 或 Edge 打开"
              : "链接已复制，粘贴到 Chrome 或 Edge 的地址栏"
          }
          className={env.kind === "unsupported" ? "btn btn-gray" : "btn btn-primary"}
        />
        {notice.phoneGuide ? (
          <Link to="/mobile" className="btn btn-gray">
            <Icon name="smartphone" />
            {notice.phoneGuide}
          </Link>
        ) : null}
        {onPhone ? (
          <Link to="/" className="btn btn-gray">
            去视频库
          </Link>
        ) : null}
      </div>
      {notice.hint ? <p className="connect-foot">{notice.hint}</p> : null}
    </section>
  );
}

/** What to do first once the extension is in and connected. */
export function TryIt({ env }: { env: BrowserEnv }) {
  const items = tryIt(browserGuideFor(env.flavor), osGuides[env.os]);
  return (
    <div className="connect-try">
      <h3>试一试</h3>
      <ol>
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ol>
    </div>
  );
}

/** 「遇到问题」: collapsed until asked for. */
export function Troubles({ browser }: { browser: BrowserGuide }) {
  return (
    <details className="connect-help">
      <summary>
        <Icon name="help" />
        <span>遇到问题</span>
        <Icon name="expand_more" className="connect-help-caret" />
      </summary>
      <dl>
        {troubles(browser).map(({ problem, fix }) => (
          <div key={problem}>
            <dt>{problem}</dt>
            <dd>{fix}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
