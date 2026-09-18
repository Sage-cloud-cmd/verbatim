import { useEffect, useRef, useState } from "react";
import { Button } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import { Dialog } from "../components/Dialog";
import { Field } from "../components/Field";
import type { CurrentUser } from "../api/session";
import { hasLegacyAIConfig, syncLegacyAIConfig } from "../api/ai";
import {
  deleteModelSettings, fetchModelSettings, listModelSettings, modelRequestFailure,
  saveModelSettings, testModelSettings, type ModelDraft, type ModelListResult,
  type ModelSettings, type ModelSlot,
} from "../api/modelSettings";
import {
  draftFromMeta, draftProblem, keyHelpUrl, keyPlaceholder, modelCloseAction,
  presetDraft, presetFor, recommendedModels, savedKeyReusable, tidyDraft,
  type ModelPreset,
} from "./modelSettings";
import { EyeIcon, EyeOffIcon } from "../design/icons";
import { normalizeBase, cleanKey } from "./aiSettings";
import { failureReason } from "../notifications/presentation";
import styles from "./dialogs.module.css";

const SLOTS: ModelSlot[] = ["asr_primary", "asr_backup", "ai"];
const LABELS = { asr_primary: "主用语音识别", asr_backup: "备用语音识别（可选）", ai: "AI 笔记" };
const REQUEST_TIMEOUT = "服务商没有响应，请稍后再试";
const REQUEST_CANCELLED = "request-cancelled";
type Busy = "listing" | "testing" | "saving" | "deleting" | "syncing" | null;
type SlotStatus = { text: string; tone: "ok" | "error" } | null;
type ModelChoices = ModelListResult & { fetched: boolean };
type SlotMap<T> = Record<ModelSlot, T>;

const slotMap = <T,>(value: T): SlotMap<T> => ({ asr_primary: value, asr_backup: value, ai: value });
const emptySettings = (): ModelSettings => ({ asr_primary: null, asr_backup: null, ai: null, shared_ai_available: false });
const initialDrafts = (): SlotMap<ModelDraft> => ({
  asr_primary: draftFromMeta(null, "asr_primary"),
  asr_backup: draftFromMeta(null, "asr_backup"),
  ai: draftFromMeta(null, "ai"),
});
const emptyChoices = (): SlotMap<ModelChoices> => ({
  asr_primary: { models: [], filtered: true, fetched: false },
  asr_backup: { models: [], filtered: true, fetched: false },
  ai: { models: [], filtered: true, fetched: false },
});

export interface AiSettingsDialogProps { open: boolean; onOpenChange: (open: boolean) => void; user: CurrentUser | undefined }

export function AiSettingsDialog({ open, onOpenChange, user }: AiSettingsDialogProps) {
  const [settings, setSettings] = useState(emptySettings);
  const [drafts, setDrafts] = useState(initialDrafts);
  const baseline = useRef(initialDrafts());
  const [ready, setReady] = useState(false);
  const [showKey, setShowKey] = useState<SlotMap<boolean>>(slotMap(false));
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<SlotMap<Busy>>(slotMap(null));
  const busyRef = useRef<SlotMap<Busy>>(slotMap(null));
  const controllers = useRef<Partial<Record<ModelSlot, AbortController>>>({});
  const [discard, setDiscard] = useState(false);
  const [loadStatus, setLoadStatus] = useState("");
  const [slotStatus, setSlotStatus] = useState<SlotMap<SlotStatus>>(slotMap(null));
  const [forceSave, setForceSave] = useState<SlotMap<boolean>>(slotMap(false));
  const [choices, setChoices] = useState<SlotMap<ModelChoices>>(emptyChoices);
  const [manual, setManual] = useState<SlotMap<boolean>>(slotMap(false));
  const [legacy, setLegacy] = useState(false);

  const abortAll = (reason: string) => {
    for (const controller of Object.values(controllers.current)) controller?.abort(reason);
    controllers.current = {};
  };

  useEffect(() => {
    if (!open) { abortAll("closed"); setDrafts(initialDrafts()); return; }
    const controller = new AbortController();
    setReady(false); setShowKey(slotMap(false)); setLoading(true); setLoadStatus(""); setDiscard(false);
    setSlotStatus(slotMap(null)); setForceSave(slotMap(false)); setChoices(emptyChoices()); setManual(slotMap(false));
    fetchModelSettings(controller.signal).then(next => {
      if (controller.signal.aborted) return;
      setSettings(next); setReady(true);
      const values = {
        asr_primary: draftFromMeta(next.asr_primary, "asr_primary"),
        asr_backup: draftFromMeta(next.asr_backup, "asr_backup"),
        ai: draftFromMeta(next.ai, "ai"),
      };
      baseline.current = values; setDrafts(values);
      setManual({
        asr_primary: Boolean(values.asr_primary.model && !recommendedModels("asr_primary", values.asr_primary).some(item => item.id === values.asr_primary.model)),
        asr_backup: Boolean(values.asr_backup.model && !recommendedModels("asr_backup", values.asr_backup).some(item => item.id === values.asr_backup.model)),
        ai: Boolean(values.ai.model),
      });
      setLegacy(!next.ai && hasLegacyAIConfig(user));
    }).catch(() => { if (!controller.signal.aborted) setLoadStatus("无法读取模型设置，请关闭后重试。"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort("closed"); abortAll("closed"); };
  }, [open, user?.id]);

  const setSlotBusy = (slot: ModelSlot, value: Busy) => {
    busyRef.current = { ...busyRef.current, [slot]: value };
    setBusy(current => ({ ...current, [slot]: value }));
  };
  const timed = async <T,>(slot: ModelSlot, action: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    controllers.current[slot]?.abort("replaced");
    const controller = new AbortController();
    controllers.current[slot] = controller;
    const timer = window.setTimeout(() => controller.abort("timeout"), 35_000);
    try {
      return await action(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) {
        if (controller.signal.reason === "timeout") throw new Error(REQUEST_TIMEOUT);
        throw new Error(REQUEST_CANCELLED);
      }
      throw error;
    } finally {
      window.clearTimeout(timer);
      if (controllers.current[slot] === controller) delete controllers.current[slot];
    }
  };
  const dirty = JSON.stringify(drafts) !== JSON.stringify(baseline.current);
  const close = () => {
    const action = modelCloseAction(dirty, discard, Object.values(busyRef.current).some(Boolean));
    if (action === "arm") {
      setDiscard(true); setLoadStatus("有未保存的修改，再点「放弃修改」或再次按 Esc 关闭。");
      return;
    }
    abortAll("closed"); onOpenChange(false);
  };
  const edit = (slot: ModelSlot, patch: Partial<ModelDraft>) => {
    setDrafts(current => ({ ...current, [slot]: { ...current[slot], ...patch } }));
    setDiscard(false); setLoadStatus(""); setForceSave(current => ({ ...current, [slot]: false }));
    setSlotStatus(current => ({ ...current, [slot]: null }));
  };
  const prepared = (slot: ModelSlot) => tidyDraft({
    ...drafts[slot],
    base_url: drafts[slot].provider === "dashscope" ? drafts[slot].base_url : normalizeBase(drafts[slot].base_url),
    key: cleanKey(drafts[slot].key),
  });
  const statusFailure = (slot: ModelSlot, error: unknown, fallback: string) => {
    if (error instanceof Error && error.message === REQUEST_CANCELLED) return;
    if (error instanceof Error && error.message === REQUEST_TIMEOUT) {
      setSlotStatus(current => ({ ...current, [slot]: { text: REQUEST_TIMEOUT, tone: "error" } })); return;
    }
    const provider = modelRequestFailure(error);
    const text = provider ? `${failureReason(provider.kind ?? "invalid")}${provider.code ? `（${provider.code}）` : ""}` : fallback;
    setSlotStatus(current => ({ ...current, [slot]: { text, tone: "error" } }));
  };
  const refreshAfterWrite = async (slot: ModelSlot, signal: AbortSignal) => {
    const next = await fetchModelSettings(signal);
    setSettings(next); setShowKey(current => ({ ...current, [slot]: false }));
    const nextDraft = draftFromMeta(next[slot], slot);
    baseline.current = { ...baseline.current, [slot]: nextDraft };
    setDrafts(current => ({ ...current, [slot]: nextDraft }));
    setLegacy(!next.ai && hasLegacyAIConfig(user));
    setDiscard(false); setForceSave(current => ({ ...current, [slot]: false }));
  };
  const save = async (slot: ModelSlot) => {
    if (busyRef.current[slot]) return;
    const draft = prepared(slot);
    const reusableMeta = savedKeyReusable(draft, settings[slot]) ? settings[slot] : null;
    const issue = draftProblem(draft, reusableMeta);
    if (issue) { setSlotStatus(current => ({ ...current, [slot]: { text: issue, tone: "error" } })); return; }
    let modelMissing = false;
    try {
      if (!forceSave[slot]) {
        setSlotBusy(slot, "testing");
        const result = await timed(slot, signal => testModelSettings(slot, draft, signal));
        if (!result.ok) {
          setForceSave(current => ({ ...current, [slot]: true }));
          setSlotStatus(current => ({ ...current, [slot]: { text: `${failureReason(result.kind ?? "invalid")}${result.code ? `（${result.code}）` : ""}`, tone: "error" } }));
          return;
        }
        modelMissing = Boolean(result.model_missing);
      }
      setSlotBusy(slot, "saving");
      await timed(slot, async signal => { await saveModelSettings(slot, draft, signal); await refreshAfterWrite(slot, signal); });
      setSlotStatus(current => ({ ...current, [slot]: { text: modelMissing ? "已保存。连接正常，但平台上没有找到这个模型名。" : `${LABELS[slot]}已保存。`, tone: "ok" } }));
    } catch (error) { statusFailure(slot, error, "操作失败，请检查配置后重试。"); }
    finally { setSlotBusy(slot, null); }
  };
  const remove = async (slot: ModelSlot) => {
    if (busyRef.current[slot]) return;
    setSlotBusy(slot, "deleting");
    try {
      await timed(slot, async signal => { await deleteModelSettings(slot, signal); await refreshAfterWrite(slot, signal); });
      setSlotStatus(current => ({ ...current, [slot]: { text: `${LABELS[slot]}已删除。`, tone: "ok" } }));
    } catch (error) { statusFailure(slot, error, "删除失败，请稍后重试。"); }
    finally { setSlotBusy(slot, null); }
  };
  const sync = async () => {
    const slot: ModelSlot = "ai";
    if (busyRef.current[slot]) return;
    setSlotBusy(slot, "syncing");
    try {
      await timed(slot, async signal => { await syncLegacyAIConfig(user, signal); await refreshAfterWrite(slot, signal); });
      setSlotStatus(current => ({ ...current, ai: { text: "AI 笔记配置已同步。", tone: "ok" } }));
    } catch (error) { statusFailure(slot, error, "同步失败，请稍后重试。"); }
    finally { setSlotBusy(slot, null); }
  };
  const loadModels = async (slot: ModelSlot) => {
    if (busyRef.current[slot]) return;
    const draft = prepared(slot);
    if (!draft.key && !savedKeyReusable(draft, settings[slot])) {
      setSlotStatus(current => ({ ...current, [slot]: { text: "先填写 Key", tone: "error" } })); return;
    }
    if (draft.provider !== "dashscope" && !/^https?:\/\//i.test(draft.base_url)) {
      setSlotStatus(current => ({ ...current, [slot]: { text: "接口地址要以 http:// 或 https:// 开头。", tone: "error" } })); return;
    }
    setSlotBusy(slot, "listing"); setSlotStatus(current => ({ ...current, [slot]: null }));
    try {
      const result = await timed(slot, signal => listModelSettings(slot, draft, signal));
      const recommended = recommendedModels(slot, draft);
      const available = new Set([...recommended.map(item => item.id), ...result.models]);
      setChoices(current => ({ ...current, [slot]: { ...result, fetched: true } }));
      setManual(current => ({ ...current, [slot]: Boolean(draft.model && !available.has(draft.model)) }));
      setSlotStatus(current => ({ ...current, [slot]: { text: `已获取 ${result.models.length} 个模型。`, tone: "ok" } }));
    } catch (error) { statusFailure(slot, error, "获取模型列表失败，请检查配置后重试。"); }
    finally { setSlotBusy(slot, null); }
  };
  const changePreset = (slot: ModelSlot, preset: ModelPreset) => {
    edit(slot, presetDraft(preset, slot));
    setChoices(current => ({ ...current, [slot]: { models: [], filtered: true, fetched: false } }));
    setManual(current => ({ ...current, [slot]: false }));
  };

  return <Dialog open={open} onOpenChange={next => next ? onOpenChange(true) : close()} title="模型设置" size="lg" dismissible={false}
    description="配置仅用于你自己的任务，Key 加密保存在服务器上。"
    footer={<Button variant="ghost" onClick={close}>{discard ? "放弃修改" : "关闭"}</Button>}>
    {loading ? <p role="status">正在读取设置…</p> : ready ? <div className={styles.stack}>
      <p>不配置时使用免费的本地识别，英文术语准确率较低。</p>
      {SLOTS.map(slot => {
        const draft = drafts[slot]; const meta = settings[slot]; const slotBusy = busy[slot];
        const reusableKey = savedKeyReusable(draft, meta);
        const recommended = recommendedModels(slot, draft);
        const recommendedIds = new Set(recommended.map(item => item.id));
        const platformModels = choices[slot].models.filter(model => !recommendedIds.has(model));
        const knownModels = new Set([...recommendedIds, ...platformModels]);
        const isManual = manual[slot] || Boolean(draft.model && !knownModels.has(draft.model));
        const selectValue = isManual ? "__manual__" : draft.model;
        const keyUrl = keyHelpUrl(draft, slot);
        return <fieldset key={slot} className={styles.modelSlot} disabled={Boolean(slotBusy)}>
          <legend>{LABELS[slot]}</legend>
          <label className={styles.modelSelectLabel}>服务商
            <select className={styles.modelSelect} value={presetFor(draft, slot)} onChange={event => changePreset(slot, event.target.value as ModelPreset)}>
              {slot === "ai" ? <><option value="siliconflow">硅基流动</option><option value="bailian">阿里百炼兼容模式</option><option value="deepseek">DeepSeek</option><option value="custom">其他 OpenAI 兼容</option></> : <><option value="dashscope">阿里百炼</option><option value="siliconflow">硅基流动</option><option value="custom">其他 OpenAI 兼容</option></>}
            </select>
          </label>
          {draft.provider !== "dashscope" ? <Field onSubmit={() => void save(slot)} label="接口地址（OpenAI 兼容）" value={draft.base_url} onChange={base_url => edit(slot, { base_url })} placeholder="https://api.example.com/v1" autoComplete="off" /> : null}
          <div className={styles.modelLabelRow}><label htmlFor={`model-select-${slot}`}>模型名</label><Button size="sm" onClick={() => void loadModels(slot)} loading={slotBusy === "listing"} loadingLabel="获取中…">获取模型列表</Button></div>
          <select id={`model-select-${slot}`} className={styles.modelSelect} value={selectValue} onChange={event => {
            if (event.target.value === "__manual__") { setManual(current => ({ ...current, [slot]: true })); edit(slot, { model: "" }); }
            else { setManual(current => ({ ...current, [slot]: false })); edit(slot, { model: event.target.value }); }
          }}>
            {!draft.model && !isManual ? <option value="">获取列表后选择模型</option> : null}
            {recommended.length ? <optgroup label="推荐">{recommended.map(item => <option key={item.id} value={item.id}>{item.id} · {item.note}</option>)}</optgroup> : null}
            {choices[slot].fetched ? <optgroup label={`平台上的模型（${platformModels.length}）`}>{platformModels.map(model => <option key={model} value={model}>{model}</option>)}</optgroup> : null}
            <option value="__manual__">手动输入…</option>
          </select>
          {isManual ? <Field onSubmit={() => void save(slot)} label="手动输入模型名" value={draft.model} onChange={model => edit(slot, { model })} autoComplete="off" /> : null}
          <Field onSubmit={() => void save(slot)} label="API Key" type={showKey[slot] ? "text" : "password"} value={draft.key} onChange={key => edit(slot, { key })} autoComplete="new-password" placeholder={keyPlaceholder(reusableKey ? meta : null)} required={!reusableKey} trailing={<button type="button" className={styles.eye} aria-label={showKey[slot] ? "隐藏正在输入的 Key" : "显示正在输入的 Key"} aria-pressed={showKey[slot]} onMouseDown={event => event.preventDefault()} onClick={() => setShowKey(current => ({ ...current, [slot]: !current[slot] }))}>{showKey[slot] ? <EyeOffIcon size={16} /> : <EyeIcon size={16} />}</button>} hint={meta && !meta.usable ? "原 Key 无法解密，请重新填写；未恢复前自动使用其他可用配置。" : reusableKey ? "留空不修改；已保存的 Key 不会回填到输入框。" : meta ? "更换服务商或接口地址后，请重新填写 Key。" : "首次保存必须填写。"} />
          {keyUrl ? <a className={styles.keyLink} href={keyUrl} target="_blank" rel="noopener noreferrer">去获取 Key ↗</a> : null}
          {slot === "ai" ? <><p>{settings.shared_ai_available ? "没有个人 AI 配置时，可使用站长共享 AI。" : "没有个人 AI 配置时只交付转录稿，不自动生成 AI 笔记。"}</p>{legacy ? <div><p>本浏览器里保存了 AI 配置，同步到服务器后，转录完成时的自动笔记也会使用它</p><Button onClick={() => void sync()} loading={slotBusy === "syncing"} loadingLabel="保存中…">同步</Button></div> : null}</> : null}
          <div className={styles.actions}><Button variant="primary" onClick={() => void save(slot)} loading={slotBusy === "testing" || slotBusy === "saving"} loadingLabel={slotBusy === "testing" ? "验证中…" : "保存中…"}>{forceSave[slot] ? "仍然保存" : "保存"}</Button><ConfirmAction label="删除" confirmLabel="确认删除？" armDwellMs={400} timeout={4000} disabled={Boolean(slotBusy) || !meta} onConfirm={() => remove(slot)} /></div>
          {slotStatus[slot] ? <p role="status" className={`${styles.status} ${slotStatus[slot]?.tone === "ok" ? styles.statusOk : styles.statusError}`}>{slotStatus[slot]?.text}</p> : null}
        </fieldset>;
      })}
    </div> : null}
    {loadStatus ? <p role="status" className={styles.status}>{loadStatus}</p> : null}
  </Dialog>;
}
