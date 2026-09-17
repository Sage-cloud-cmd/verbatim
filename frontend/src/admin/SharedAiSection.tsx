/**
 * 共享 AI。
 *
 * 这块配置原来只存在于工作台「AI 设置」弹窗的管理员分支里——一个**给全站所有
 * 会员用的**开关，藏在一个每个会员都会打开的个人设置弹窗里。这次把它搬到
 * 后台，成为一个独立分区；老弹窗一行不动（它仍然是会员配置自己密钥的地方）。
 *
 * 密钥的边界：
 *   · 服务端**永远不返回密钥**，GET 只说 `has_key`。所以这里的输入框永远是空的，
 *     不是「加载后再填上」，而是根本没有可填的东西；
 *   · 保存时留空 = 沿用已存的那把（服务端的 set_shared_ai_config 就是这么定的），
 *     于是改模型不必重新粘一次密钥；
 *   · 输入框 type=password + autocomplete=off，不进任何存储、不进 URL、不打日志。
 */
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { clearSharedAI, saveSharedAI, testSharedAI } from "../api/admin";
import { Button } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import { Field } from "../components/Field";
import { Skeleton } from "../components/Skeleton";
import { describeError, useAsyncAction } from "../hooks/useAsyncAction";
import { streamCheckLine } from "../dialogs/aiSettings";
import { cx } from "../lib/cx";
import { invalidateAfterSharedAIAction, useSharedAI } from "./useAdminData";
import styles from "./admin.module.css";

/** 与 ConfirmAction 的说明同一个理由：不让一次双击既布防又确认。 */
const ARM_DWELL_MS = 400;

export function SharedAiSection() {
  const client = useQueryClient();
  const shared = useSharedAI();
  const [sharedForAll, setSharedForAll] = useState<boolean | null>(null);
  const [key, setKey] = useState("");
  const [baseUrl, setBaseUrl] = useState<string | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 自检结果自己一行：它既不是保存的错误，也不该被下一次输入抹掉之外的任何事件清掉。
  const [probe, setProbe] = useState<{ text: string; kind: "info" | "ok" | "warn" | "error" } | null>(null);

  const data = shared.data;
  // 未编辑过的字段跟着服务端的值走；一旦动过就以输入为准（null = 还没动过）。
  const baseUrlValue = baseUrl ?? data?.base_url ?? "";
  const modelValue = model ?? data?.model ?? "";

  const save = useAsyncAction(
    async () => {
      setError(null);
      setProbe(null);
      return saveSharedAI({ shared_for_all: sharedForAll ?? data?.shared_for_all ?? false, key, base_url: baseUrlValue.trim(), model: modelValue.trim() });
    },
    {
      silent: true,
      onSuccess: () => {
        // 明文密钥用完即弃：保存成功后把输入框清空，页面上不留副本。
        setKey("");
        setBaseUrl(null);
        setModel(null);
        setSharedForAll(null);
        invalidateAfterSharedAIAction(client);
      },
      onError: (caught) => setError(describeError(caught)),
    },
  );

  /**
   * 实测这份配置。
   *
   * 两件事一起测：能不能连上（短请求），以及**能不能一口气写完一份笔记**（长文流式）。
   * 后者才是会员真正会遇到的通路——中转站最常见的坏法是短请求正常、长输出中途断，
   * 只测前者会给出一个绿灯，然后每条视频的 AI 笔记都在后台静默失败。
   * 密钥留空就测已保存的那把：改模型或地址后不必重新粘一次 key。
   */
  const test = useAsyncAction(
    async () => {
      setError(null);
      setProbe({ text: "正在实测这份配置（含长文生成，可能要十几秒）…", kind: "info" });
      return testSharedAI({ key, base_url: baseUrlValue.trim(), model: modelValue.trim() });
    },
    {
      silent: true,
      onSuccess: (result) => {
        const seconds = (result.latency_ms / 1000).toFixed(1);
        const head = `连接正常：${result.model}（${seconds} 秒）。`;
        const stream = streamCheckLine(result);
        setProbe({
          text: stream ? `${head}\n${stream}` : head,
          kind: result.stream_ok === false ? "warn" : "ok",
        });
      },
      onError: (caught) => setProbe({ text: describeError(caught), kind: "error" }),
    },
  );

  return (
    <section className={styles.stack} aria-label="共享 AI">
      <div className={styles.sectionHead}>
        <h2 className={styles.sectionTitle}>共享 AI</h2>
        <span className={styles.sectionNote}>
          关闭共享时仅用于你自己的任务。
        </span>
      </div>

      {shared.isPending ? (
        <Skeleton height={220} />
      ) : shared.isError || !data ? (
        <p className={styles.inlineError}>
          {shared.error instanceof Error ? shared.error.message : "无法读取共享 AI 配置"}
        </p>
      ) : (
        <div className={styles.card}>
          <div className={styles.summary}>
            <span className={cx(styles.badge, data.enabled ? styles.badgeOn : styles.badgeOff)}>
              {data.enabled ? "已配置" : "未配置"}
            </span>
            <span>
              接口地址{" "}
              <span className={cx(styles.summaryValue, "mono")}>{data.base_url || "默认"}</span>
            </span>
            <span>
              模型 <span className={cx(styles.summaryValue, "mono")}>{data.model || "默认"}</span>
            </span>
            <span>{data.has_key ? "已保存 Key" : "尚未保存 Key"}</span>
          </div>

          <label><input type="checkbox" checked={sharedForAll ?? data.shared_for_all ?? false} onChange={event => setSharedForAll(event.target.checked)} /> 共享给全站用户</label>
          <p>关闭时只用于你自己的任务；打开后，没有配置自己 AI 的用户也会使用这份配置，费用由你承担</p>
          <Field
            label="密钥"
            type="password"
            value={key}
            onChange={setKey}
            autoComplete="off"
            placeholder={data.has_key ? "留空表示沿用已保存的密钥" : "sk-…"}
            hint={
              data.has_key
                ? "服务端不会回显已保存的密钥。只改模型或地址时这一栏留空即可。"
                : "首次配置必须填写。保存后就再也不会被显示出来。"
            }
          />
          <Field
            label="接口地址"
            value={baseUrlValue}
            onChange={setBaseUrl}
            placeholder="https://api.example.com/v1"
            hint="要以 http:// 或 https:// 开头，且不能指向本机或内网。留空用默认。"
          />
          <Field
            label="模型"
            value={modelValue}
            onChange={setModel}
            placeholder="gpt-4o-mini"
            hint="留空用默认模型。"
            onSubmit={() => void save.run()}
          />

          {error ? <p className={styles.inlineError}>{error}</p> : null}

          {probe ? (
            <p
              className={cx(
                styles.probe,
                probe.kind === "ok" && styles.probeOk,
                probe.kind === "warn" && styles.probeWarn,
                probe.kind === "error" && styles.probeError,
              )}
              role={probe.kind === "error" ? "alert" : "status"}
              aria-live={probe.kind === "error" ? "assertive" : "polite"}
            >
              {probe.text}
            </p>
          ) : null}

          <div className={styles.formActions}>
            <Button variant="primary" {...save.buttonProps} loadingLabel="保存中…">
              保存
            </Button>
            <Button {...test.buttonProps} loadingLabel="测试中…" disabled={!data.has_key && !key}>
              测试连接
            </Button>
            {data.enabled ? (
              <ConfirmAction
                label="清除配置"
                confirmLabel="确认清除？会员将失去共享 AI"
                armDwellMs={ARM_DWELL_MS}
                timeout={6000}
                loadingLabel="清除中…"
                onConfirm={async () => {
                  await clearSharedAI();
                  setKey("");
                  setBaseUrl(null);
                  setModel(null);
                  setSharedForAll(null);
                  invalidateAfterSharedAIAction(client);
                }}
                actionOptions={{ successMessage: "已取消全站共享 AI 配置" }}
              />
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}
