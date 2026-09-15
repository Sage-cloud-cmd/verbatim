/**
 * 浏览器扩展的下载地址。
 *
 * 扩展包**不由本站托管**：站长把打好的 ZIP 传到网盘（`bash scripts/package_extension.sh`
 * 出包），把分享链接填在这里，工作台的「浏览器扩展」弹窗就据此给出下载按钮。
 * 没配就没有按钮，弹窗会明说还没配，而不是给一个点了没反应的死按钮。
 *
 * 为什么放后台而不是环境变量：网盘每传一次新文件就换一条分享链接，站长要能
 * 随时自己改，不该为了换一条链接去登服务器改 .env 再重启。
 *
 * 两件事界面上必须说清楚，因为它们都属于「不说就会踩、踩了也不报错」：
 *   · 分享链接里的提取码等于公开给所有能登录的人——这一页填的东西，
 *     每个会员都看得到；
 *   · 网盘那份包不会自己跟着代码走，版本要站长手填、手动同步。
 */
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { clearExtensionDownload, saveExtensionDownload } from "../api/admin";
import { Button } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import { Field } from "../components/Field";
import { Skeleton } from "../components/Skeleton";
import { describeError, useAsyncAction } from "../hooks/useAsyncAction";
import { cx } from "../lib/cx";
import { invalidateAfterExtensionAction, useExtensionDownload } from "./useAdminData";
import styles from "./admin.module.css";

/** 与 ConfirmAction 的说明同一个理由：不让一次双击既布防又确认。 */
const ARM_DWELL_MS = 400;

export function ExtensionSection() {
  const client = useQueryClient();
  const extension = useExtensionDownload();
  // null = 这一栏还没被动过，跟着服务端的值走；动过之后以输入为准。
  const [url, setUrl] = useState<string | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const data = extension.data;
  const urlValue = url ?? data?.url ?? "";
  const labelValue = label ?? data?.label ?? "";
  const versionValue = version ?? data?.version ?? "";
  const noteValue = note ?? data?.note ?? "";

  const resetDraft = () => {
    setUrl(null);
    setLabel(null);
    setVersion(null);
    setNote(null);
  };

  const save = useAsyncAction(
    async () => {
      setError(null);
      return saveExtensionDownload({
        url: urlValue.trim(),
        label: labelValue.trim(),
        version: versionValue.trim(),
        note: noteValue.trim(),
      });
    },
    {
      silent: true,
      onSuccess: () => {
        resetDraft();
        invalidateAfterExtensionAction(client);
      },
      onError: (caught) => setError(describeError(caught)),
    },
  );

  return (
    <section className={styles.stack} aria-label="浏览器扩展">
      <div className={styles.sectionHead}>
        <h2 className={styles.sectionTitle}>浏览器扩展</h2>
        <span className={styles.sectionNote}>
          扩展包放在你自己的网盘上。把分享链接填在这儿，会员在工作台的「浏览器扩展」
          里就能直接点下载。
        </span>
      </div>

      {extension.isPending ? (
        <Skeleton height={220} />
      ) : extension.isError || !data ? (
        <p className={styles.inlineError}>
          {extension.error instanceof Error ? extension.error.message : "无法读取扩展下载配置"}
        </p>
      ) : (
        <div className={styles.card}>
          <div className={styles.summary}>
            <span className={cx(styles.badge, data.configured ? styles.badgeOn : styles.badgeOff)}>
              {data.configured ? "已配置" : "未配置"}
            </span>
            <span>
              版本 <span className={cx(styles.summaryValue, "mono")}>{data.version || "未填"}</span>
            </span>
            {data.configured ? (
              <span>
                {/* 让站长点一下就能确认这条链接真的还能用——网盘链接会过期。 */}
                <a
                  className={styles.summaryValue}
                  href={data.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  打开试试
                </a>
              </span>
            ) : null}
          </div>

          <Field
            label="下载地址"
            required
            value={urlValue}
            onChange={setUrl}
            placeholder="https://share.example.com/s/xxxx?code=xxxx"
            hint="网盘分享链接，必须以 http:// 或 https:// 开头。注意：链接里的提取码所有登录用户都看得到。"
          />
          <Field
            label="按钮文案"
            value={labelValue}
            onChange={setLabel}
            placeholder="下载扩展包"
            maxLength={40}
            hint="留空就用「下载扩展包」。"
          />
          <Field
            label="版本"
            value={versionValue}
            onChange={setVersion}
            placeholder="0.18.3"
            maxLength={24}
            hint="网盘那份包的版本，手填。它不会自己跟着代码走——每次传新包记得改这里。"
          />
          <Field
            label="补充说明"
            value={noteValue}
            onChange={setNote}
            placeholder="例：提取码 zero，下载后解压即可"
            maxLength={200}
            hint="显示在下载按钮下面。留空就不显示。"
            onSubmit={() => void save.run()}
          />

          {error ? <p className={styles.inlineError}>{error}</p> : null}

          <div className={styles.formActions}>
            <Button variant="primary" {...save.buttonProps} loadingLabel="保存中…">
              保存
            </Button>
            {data.configured ? (
              <ConfirmAction
                label="移除地址"
                confirmLabel="确认移除？会员将看不到下载按钮"
                armDwellMs={ARM_DWELL_MS}
                timeout={6000}
                loadingLabel="移除中…"
                onConfirm={async () => {
                  await clearExtensionDownload();
                  resetDraft();
                  invalidateAfterExtensionAction(client);
                }}
                actionOptions={{ successMessage: "已移除扩展下载地址" }}
              />
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
