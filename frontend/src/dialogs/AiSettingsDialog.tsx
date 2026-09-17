import { useEffect, useRef, useState } from "react";
import { Button } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import { Dialog } from "../components/Dialog";
import { Field } from "../components/Field";
import type { CurrentUser } from "../api/session";
import { hasLegacyAIConfig, syncLegacyAIConfig } from "../api/ai";
import { fetchModelSettings, saveModelSettings, deleteModelSettings, testModelSettings, type ModelSettings, type ModelSlot, type ModelDraft } from "../api/modelSettings";
import { draftFromMeta, presetDraft, presetFor, keyPlaceholder, tidyDraft, draftProblem, modelCloseAction, type AsrPreset } from "./modelSettings";
import { EyeIcon, EyeOffIcon } from "../design/icons";
import { normalizeBase, cleanKey } from "./aiSettings";
import { failureReason } from "../notifications/presentation";
import styles from "./dialogs.module.css";

const SLOTS: ModelSlot[] = ["asr_primary", "asr_backup", "ai"];
const LABELS = { asr_primary: "主用语音识别", asr_backup: "备用语音识别（可选）", ai: "AI 笔记" };
const emptySettings = (): ModelSettings => ({ asr_primary: null, asr_backup: null, ai: null, shared_ai_available: false });
const initialDrafts = () => ({ asr_primary: draftFromMeta(null), asr_backup: draftFromMeta(null), ai: draftFromMeta(null, true) });
export interface AiSettingsDialogProps { open: boolean; onOpenChange: (open: boolean) => void; user: CurrentUser | undefined }
export function AiSettingsDialog({ open, onOpenChange, user }: AiSettingsDialogProps) {
  const [settings, setSettings] = useState(emptySettings);
  const [drafts, setDrafts] = useState(initialDrafts);
  const baseline = useRef(initialDrafts());
  const [ready, setReady] = useState(false);
  const [showKey, setShowKey] = useState<Record<ModelSlot, boolean>>({ asr_primary: false, asr_backup: false, ai: false });
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [discard, setDiscard] = useState(false);
  const [status, setStatus] = useState("");
  const [legacy, setLegacy] = useState(false);
  useEffect(() => {
    if (!open) { setDrafts(initialDrafts()); return; }
    const controller = new AbortController();
    setReady(false); setShowKey({ asr_primary: false, asr_backup: false, ai: false });
    setLoading(true); setStatus(""); setDiscard(false);
    fetchModelSettings(controller.signal).then(next => {
      if (controller.signal.aborted) return;
      setSettings(next); setReady(true);
      const values = { asr_primary: draftFromMeta(next.asr_primary), asr_backup: draftFromMeta(next.asr_backup), ai: draftFromMeta(next.ai, true) };
      baseline.current = values; setDrafts(values);
      setLegacy(!next.ai && hasLegacyAIConfig(user));
    }).catch(() => { if (!controller.signal.aborted) setStatus("无法读取模型设置，请关闭后重试。"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [open, user?.id]);
  const dirty = JSON.stringify(drafts) !== JSON.stringify(baseline.current);
  const close = () => {
    const action = modelCloseAction(dirty, discard, busyRef.current);
    if (action === "wait") return;
    if (action === "arm") { setDiscard(true); setStatus("有未保存的修改，再点「放弃修改」或再次按 Esc 关闭。"); }
    else onOpenChange(false);
  };
  const edit = (slot: ModelSlot, patch: Partial<ModelDraft>) => {
    setDrafts(current => ({ ...current, [slot]: { ...current[slot], ...patch } })); setDiscard(false); setStatus("");
  };
  const act = async (slot: ModelSlot, action: "save" | "test" | "delete" | "sync") => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setStatus("");
    try {
      const draft = tidyDraft(slot === "ai" ? { ...drafts[slot], base_url: normalizeBase(drafts[slot].base_url), key: cleanKey(drafts[slot].key) } : drafts[slot]);
      if (action === "save" || action === "test") {
        const issue = draftProblem(draft, settings[slot]);
        if (issue) { setStatus(issue); return; }
      }
      if (action === "test") {
        const result = await testModelSettings(slot, draft);
        setStatus(result.ok ? `${LABELS[slot]}连接正常。测试不会保存配置。` : `${failureReason(result.kind ?? "invalid")}${result.code ? `（${result.code}）` : ""}`);
        return;
      }
      if (action === "save") await saveModelSettings(slot, draft);
      else if (action === "delete") await deleteModelSettings(slot);
      else await syncLegacyAIConfig(user);
      const next = await fetchModelSettings();
      setSettings(next); setShowKey(current => ({ ...current, [slot]: false }));
      const nextDraft = draftFromMeta(next[slot], slot === "ai");
      baseline.current = { ...baseline.current, [slot]: nextDraft };
      setDrafts(current => ({ ...current, [slot]: nextDraft }));
      setLegacy(!next.ai && hasLegacyAIConfig(user));
      setDiscard(false); setStatus(action === "delete" ? `${LABELS[slot]}已删除。` : `${LABELS[slot]}已保存。`);
    } catch { setStatus("操作失败，请检查配置后重试。测试失败可能是余额、权限、临时故障或返回异常。"); }
    finally { busyRef.current = false; setBusy(false); }
  };
  return <Dialog open={open} onOpenChange={next => next ? onOpenChange(true) : close()} title="模型设置" size="lg" dismissible={false}
    description="配置仅用于你自己的任务，Key 加密保存在服务器上。"
    footer={<Button variant="ghost" onClick={close} disabled={busy}>{discard ? "放弃修改" : "关闭"}</Button>}>
    {loading ? <p role="status">正在读取设置…</p> : ready ? <div className={styles.stack}>
      <p>不配置时使用免费的本地识别，英文术语准确率较低。</p>
      {SLOTS.map(slot => { const draft = drafts[slot]; const meta = settings[slot]; return <fieldset key={slot} className={styles.modelSlot} disabled={busy}>
        <legend>{LABELS[slot]}</legend>
        {slot !== "ai" ? <label className={styles.modelSelectLabel}>服务商<select className={styles.modelSelect} value={presetFor(draft)} onChange={event => edit(slot, presetDraft(event.target.value as AsrPreset))}>
          <option value="dashscope">阿里百炼</option><option value="siliconflow">硅基流动</option><option value="custom">其他 OpenAI 兼容</option>
        </select></label> : null}
        {draft.provider !== "dashscope" ? <Field onSubmit={() => void act(slot, "save")} label="接口地址（OpenAI 兼容）" value={draft.base_url} onChange={base_url => edit(slot, { base_url })} placeholder="https://api.example.com/v1" autoComplete="off" /> : null}
        <Field onSubmit={() => void act(slot, "save")} label="模型名" value={draft.model} onChange={model => edit(slot, { model })} autoComplete="off" />
        <Field onSubmit={() => void act(slot, "save")} label="API Key" type={showKey[slot] ? "text" : "password"} value={draft.key} onChange={key => edit(slot, { key })} autoComplete="new-password" placeholder={keyPlaceholder(meta)} required={!meta || !meta.usable} trailing={<button type="button" className={styles.eye} aria-label={showKey[slot] ? "隐藏正在输入的 Key" : "显示正在输入的 Key"} aria-pressed={showKey[slot]} onMouseDown={event => event.preventDefault()} onClick={() => setShowKey(current => ({ ...current, [slot]: !current[slot] }))}>{showKey[slot] ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}</button>} hint={meta && !meta.usable ? "原 Key 无法解密，请重新填写；未恢复前自动使用其他可用配置。" : meta ? "留空不修改；已保存的 Key 不会回填到输入框。" : "首次保存必须填写。"} />
        {slot === "ai" ? <>
          <p>{settings.shared_ai_available ? "没有个人 AI 配置时，可使用站长共享 AI。" : "没有个人 AI 配置时只交付转录稿，不自动生成 AI 笔记。"}</p>
          {legacy ? <div><p>本浏览器里保存了 AI 配置，同步到服务器后，转录完成时的自动笔记也会使用它</p><Button onClick={() => void act("ai", "sync")} disabled={busy}>同步</Button></div> : null}
        </> : null}
        <div className={styles.actions}>
          <Button onClick={() => void act(slot, "test")} disabled={busy}>测试连接</Button>
          <Button variant="primary" onClick={() => void act(slot, "save")} disabled={busy}>保存</Button>
          <ConfirmAction label="删除" confirmLabel="确认删除？" armDwellMs={400} timeout={4000} disabled={busy || !meta} onConfirm={() => act(slot, "delete")} />
        </div>
      </fieldset>; })}
    </div> : null}
    {status ? <p role="status" className={styles.status}>{status}</p> : null}
  </Dialog>;
}
