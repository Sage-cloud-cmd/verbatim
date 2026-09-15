/**
 * 浏览器扩展连接。
 *
 * 检测与配对的状态机在**页面层**（workbench/useExtensionBridge.ts）：扩展在
 * `document_idle` 就发 `VT_EXTENSION_PRESENT`，那时这个弹窗还没挂载。这里只是
 * 那份状态的一个视图 + 三个动作。
 *
 * 令牌的边界（与老页面相同，且更严）：
 *   · 「一键连接」全程不显示令牌，它只经 postMessage 交给扩展；
 *   · 只有用户**显式点了「手动生成令牌」**，令牌才出现在一个带警告的揭示框里；
 *   · 令牌不进 toast、不进错误文案、不进 console、不进 URL、不进任何存储；
 *   · 「吊销令牌」走行内二次确认（老页面用的是原生 confirm）。
 */
import { useEffect, useState } from "react";

import { Button } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import { Dialog } from "../components/Dialog";
import { useToast } from "../components/Toast";
import { describeError, useAsyncAction } from "../hooks/useAsyncAction";
import { cx } from "../lib/cx";
import {
  fetchImportTokenStatus,
  issueImportToken,
  revokeImportToken,
} from "../api/importToken";
import { fetchExtensionDownload, type ExtensionDownload } from "../api/extension";
import type { ExtensionBridge } from "../workbench/useExtensionBridge";
import {
  BOUNDARY_NOTE,
  EXTENSION_COPY,
  TOKEN_REGENERATE_NOTE,
  TOKEN_WARNING,
  bookmarkletSource,
  extensionState,
} from "./extensionState";
import styles from "./dialogs.module.css";

const STATE_CLASS = {
  paired: "statePaired",
  present: "statePresent",
  absent: "stateAbsent",
} as const;

export interface ExtensionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bridge: ExtensionBridge;
}

export function ExtensionDialog({ open, onOpenChange, bridge }: ExtensionDialogProps) {
  const toast = useToast();
  const [configured, setConfigured] = useState(false);
  /** 用户点了「手动生成令牌」之后才有值。关闭弹窗即丢弃。 */
  const [revealed, setRevealed] = useState<string | null>(null);
  const [bookmarklet, setBookmarklet] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 站长配的下载地址。没配（或还没取到）就没有下载按钮。 */
  const [download, setDownload] = useState<ExtensionDownload | null>(null);

  const state = extensionState(bridge);
  const copy = EXTENSION_COPY[state];

  useEffect(() => {
    if (!open) {
      // 关掉就把明文丢掉，不让它跨越一次开关活下来。
      setRevealed(null);
      setBookmarklet(null);
      setError(null);
      return;
    }
    // 打开弹窗时再问扩展一次。用户是**带着疑问**打开这个弹窗的
    // （「怎么又说没连上」），此刻重新校准一次状态，比让他再点一次连接强。
    bridge.refresh();
    const controller = new AbortController();
    fetchImportTokenStatus(controller.signal)
      .then((status) => setConfigured(status.configured))
      .catch(() => {
        /* 探测失败不影响主流程：吊销按钮保持隐藏 */
      });
    fetchExtensionDownload(controller.signal)
      .then(setDownload)
      .catch(() => {
        /* 取不到就当没配：下面会显示「站长还没配置下载地址」，而不是一个死按钮 */
      });
    return () => controller.abort();
  }, [open, bridge.refresh]);

  const pair = useAsyncAction(
    async () => {
      setError(null);
      await bridge.pair();
    },
    { silent: true, onError: (caught) => setError(describeError(caught)) },
  );

  const makeToken = useAsyncAction(
    async () => {
      setError(null);
      const result = await issueImportToken();
      setRevealed(result.token);
      setConfigured(true);
      // 提示里**不带令牌**：toast 会被读屏念出来，也可能被截图。
      toast.success("令牌已生成", "请复制到扩展设置。之前的配对与旧书签已失效。");
    },
    { silent: true, onError: (caught) => setError(describeError(caught)) },
  );

  const makeBookmarklet = useAsyncAction(
    async () => {
      setError(null);
      const result = await issueImportToken();
      setBookmarklet(bookmarkletSource(result.token, window.location.origin));
      setConfigured(true);
      toast.success("书签已生成", "把它拖到书签栏。之前的配对与旧书签已失效。");
    },
    { silent: true, onError: (caught) => setError(describeError(caught)) },
  );

  const copyToken = useAsyncAction(
    async () => {
      if (!revealed) return;
      await navigator.clipboard.writeText(revealed);
    },
    {
      silent: true,
      onSuccess: () => toast.success("令牌已复制", "粘贴到扩展设置即可"),
      onError: () => toast.error("无法自动复制", "请手动选中令牌后复制"),
    },
  );

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="浏览器扩展"
      description="YouTube、B 站、抖音与小鹅通的统一导入入口。装一次，之后在视频页直接导入。"
      footer={
        <Button variant="primary" onClick={() => onOpenChange(false)}>
          关闭
        </Button>
      }
    >
      <div className={styles.stack}>
        <p className={styles.stateRow} role="status">
          <span className={cx(styles.stateBadge, styles[STATE_CLASS[state]])}>{copy.label}</span>
          <span>{copy.text}</span>
        </p>

        <ol className={styles.steps}>
          <li>
            <strong>下载扩展包</strong>
            <span>
              解压到一个<strong>不会被删掉</strong>的文件夹。Chrome 之后每次启动都要从
              这个位置读扩展，文件夹删了或移走，扩展就失效。
            </span>
            {download?.configured && download.url ? (
              <>
                <div className={styles.actions}>
                  {/*
                    下载地址指向站长配的网盘，是站外链接，所以：
                      · target="_blank" —— 不把用户从登录着的工作台带走；
                      · rel 必须带 noopener —— 否则新页面能通过 window.opener
                        把本页导航到任意地址，而本页是登录态。
                  */}
                  <a
                    className={styles.downloadLink}
                    href={download.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-press="lift"
                  >
                    {download.label || "下载扩展包"}
                  </a>
                  {download.version ? (
                    <span className={styles.downloadMeta}>版本 {download.version}</span>
                  ) : null}
                </div>
                {download.note ? <p className={styles.downloadNote}>{download.note}</p> : null}
              </>
            ) : (
              <p className={styles.downloadNote}>
                站长还没有配置下载地址。请联系站长在后台「浏览器扩展」里填上，
                或直接向他要安装包。
              </p>
            )}
          </li>
          <li>
            <strong>在 Chrome 里加载</strong>
            <span>
              打开 <code>chrome://extensions</code>，开启右上角「开发者模式」，点
              「加载已解压的扩展程序」，选中解压后
              <strong>直接能看到 manifest.json 的那个文件夹</strong>。
            </span>
          </li>
          <li>
            <strong>连接工作台</strong>
            <span>装好或重载扩展后刷新本页，再点下面的连接按钮，令牌会自动写入扩展。</span>
          </li>
          <li>
            <strong>开始导入</strong>
            <span>在视频页点扩展图标，选「转录当前视频」。</span>
          </li>
        </ol>

        <p className={styles.noteQuiet}>
          Chrome 启动时可能提示「停用开发者模式扩展」，点「保留」即可——不在 Chrome
          应用商店上架的扩展只能这样安装。扩展有更新时回到这里重新下载，解压覆盖原文件夹，
          再到 <code>chrome://extensions</code> 点 ↻ 重载。
        </p>

        <div className={styles.actions}>
          <Button variant="primary" {...pair.buttonProps} loadingLabel="连接中…">
            一键连接扩展
          </Button>
          <Button {...makeToken.buttonProps} loadingLabel="生成中…">
            手动生成令牌
          </Button>
          {configured ? (
            <ConfirmAction
              label="吊销令牌"
              confirmLabel="确认吊销？扩展与书签会立即失效"
              variant="ghost"
              confirmVariant="danger"
              armDwellMs={400}
              timeout={6000}
              loadingLabel="吊销中…"
              onConfirm={async () => {
                await revokeImportToken();
                setConfigured(false);
                setRevealed(null);
                setBookmarklet(null);
                toast.success("令牌已吊销");
              }}
            />
          ) : null}
        </div>

        {bridge.warning ? (
          <p className={cx(styles.status, styles.statusError)} role="alert">
            {bridge.warning}
          </p>
        ) : null}
        {error ? <p className={styles.inlineError}>{error}</p> : null}

        {revealed ? (
          <div className={styles.tokenBox}>
            <code className={cx(styles.tokenValue, "mono")}>{revealed}</code>
            <span className={styles.tokenWarn}>{TOKEN_WARNING}</span>
            <span className={styles.noteQuiet}>{TOKEN_REGENERATE_NOTE}</span>
            <div className={styles.actions}>
              <Button size="sm" {...copyToken.buttonProps}>
                复制令牌
              </Button>
            </div>
          </div>
        ) : null}

        <details className={styles.details}>
          <summary className={styles.summary}>备用书签方式（不安装扩展时使用）</summary>
          <div className={styles.detailsBody}>
            <p className={styles.note}>
              生成一枚书签，在自己的 YouTube 页面点击它即可把字幕发回本站。
              {TOKEN_REGENERATE_NOTE}
            </p>
            <div className={styles.actions}>
              <Button size="sm" {...makeBookmarklet.buttonProps} loadingLabel="生成中…">
                生成我的书签
              </Button>
            </div>
            {bookmarklet ? (
              <>
                <p className={styles.note}>把下面这条拖到浏览器书签栏：</p>
                <a
                  className={styles.bookmarklet}
                  /**
                   * href **必须**用 DOM API 写，不能作为 JSX 属性传。
                   * React 19 会把 `javascript:` 开头的 href 换成一句
                   * `javascript:throw new Error('React has blocked a javascript: URL…')`
                   * ——实测拖出去的书签点一下只会抛错。这是真实浏览器验证抓到的：
                   * 属性看起来设上了，值却被替换过。
                   */
                  ref={(node) => {
                    if (node) node.setAttribute("href", bookmarklet);
                  }}
                  draggable
                  onClick={(event) => {
                    // 直接点开它会在当前页执行，什么也不会发生。
                    event.preventDefault();
                    toast.info("不要直接点开", "请把它拖到书签栏，再到 YouTube 页面使用");
                  }}
                >
                  抓取 YouTube 字幕
                </a>
              </>
            ) : null}
          </div>
        </details>

        <p className={styles.noteQuiet}>{BOUNDARY_NOTE}</p>
      </div>
    </Dialog>
  );
}
