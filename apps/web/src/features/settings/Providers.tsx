import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ProviderDraft,
  ProviderKind,
  ProviderSetting,
  ProviderSlot,
} from "@verbatim/contract";
import { type FormEvent, useEffect, useId, useState } from "react";
import { api } from "../../api/client";
import { describeError, describeTestFailure } from "../../api/errors";
import { keys, providersQuery } from "../../api/queries";
import { ErrorNote, Loading } from "../../components/common";
import { ConfirmDialog } from "../../components/Dialog";
import { formatRelative } from "../../lib/format";

const slotInfo: Record<ProviderSlot, { title: string; hint: string }> = {
  asr_primary: { title: "语音识别（主）", hint: "转录时先用它。" },
  asr_backup: { title: "语音识别（备用）", hint: "主服务失败时才用，可以不配。" },
  llm: { title: "LLM（写笔记）", hint: "不配就只转录，不生成笔记。" },
};

const providerLabels: Record<ProviderKind, string> = {
  dashscope: "阿里云百炼",
  siliconflow: "硅基流动",
  openai_compatible: "OpenAI 兼容接口",
};

type Form = { provider: ProviderKind; baseUrl: string; model: string; apiKey: string };
type Busy = "test" | "models" | "save" | "delete" | null;
type Message = { tone: "ok" | "warn" | "error"; text: string } | null;

const emptyForm = (): Form => ({ provider: "dashscope", baseUrl: "", model: "", apiKey: "" });
const formFrom = (s: ProviderSetting | undefined): Form =>
  s ? { provider: s.provider, baseUrl: s.baseUrl ?? "", model: s.model, apiKey: "" } : emptyForm();

const tooMany = "操作太频繁：每分钟最多测试或获取模型列表 10 次，请稍后再试";

function SlotCard({ slot, saved }: { slot: ProviderSlot; saved: ProviderSetting | undefined }) {
  const queryClient = useQueryClient();
  const id = useId();
  const [form, setForm] = useState<Form>(() => formFrom(saved));
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<Message>(null);
  const [models, setModels] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Reset the form whenever the stored setting changes (after save or delete).
  const savedStamp = saved?.updatedAt ?? "none";
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the stored version only
  useEffect(() => {
    setForm(formFrom(saved));
  }, [savedStamp]);

  const needsBaseUrl = form.provider === "openai_compatible";
  // A stored key is reused only while provider and base URL are unchanged.
  const keyReusable =
    saved !== undefined &&
    saved.provider === form.provider &&
    (saved.baseUrl ?? "") === (needsBaseUrl ? form.baseUrl.trim() : "");

  /**
   * The form as a contract draft, or a message saying what is missing. Listing models happens
   * before a model is chosen, so `requireModel = false` skips that check (the field is not sent).
   */
  function draft(requireModel = true): ProviderDraft | string {
    const model = form.model.trim();
    const baseUrl = form.baseUrl.trim();
    if (needsBaseUrl) {
      try {
        new URL(baseUrl);
      } catch {
        return "请填写完整的接口地址，例如 https://api.example.com/v1";
      }
    }
    if (requireModel && !/^[\x20-\x7e]{1,100}$/.test(model))
      return "请填写模型名称（英文、数字和符号，最多 100 个字符）";
    if (!form.apiKey && !keyReusable)
      return saved ? "换了服务商或接口地址，需要重新填写 Key" : "请填写 Key";
    return {
      provider: form.provider,
      baseUrl: needsBaseUrl ? baseUrl : null,
      model,
      ...(form.apiKey ? { apiKey: form.apiKey } : {}),
    };
  }

  async function run(kind: Exclude<Busy, null>, action: () => Promise<void>) {
    setBusy(kind);
    setMessage(null);
    try {
      await action();
    } catch (e) {
      setMessage({
        tone: "error",
        text: describeError(e, {
          limit_reached: tooMany,
          validation_failed: "填写的内容不符合要求，请检查接口地址、模型和 Key",
        }),
      });
    } finally {
      setBusy(null);
    }
  }

  function withDraft(then: (d: ProviderDraft) => Promise<void>) {
    const d = draft();
    if (typeof d === "string") {
      setMessage({ tone: "error", text: d });
      return null;
    }
    return () => then(d);
  }

  function test() {
    const go = withDraft(async (body) => {
      const result = await api("testProvider", { params: { slot }, body });
      if (!result.ok)
        setMessage({ tone: "error", text: `测试失败：${describeTestFailure(result.reason)}` });
      else if (result.modelMissing)
        setMessage({
          tone: "warn",
          text: `Key 可用，但服务商的模型列表里没有「${body.model}」，请检查模型名称。`,
        });
      else setMessage({ tone: "ok", text: "测试通过，可以使用。" });
    });
    if (go) void run("test", go);
  }

  function fetchModels() {
    const body = draft(false);
    if (typeof body === "string") {
      setMessage({ tone: "error", text: body });
      return;
    }
    void run("models", async () => {
      const { model: _unused, ...withoutModel } = body;
      const result = await api("listProviderModels", { params: { slot }, body: withoutModel });
      setModels(result.models);
      setMessage(
        result.models.length === 0
          ? { tone: "warn", text: "服务商没有返回可用的模型。" }
          : {
              tone: "ok",
              text: `获取到 ${result.models.length} 个模型${result.filtered ? "（已按用途筛选）" : ""}，可在模型输入框里选择。`,
            },
      );
    });
  }

  function save(event: FormEvent) {
    event.preventDefault();
    const go = withDraft(async (body) => {
      const next = await api("putProvider", { params: { slot }, body });
      queryClient.setQueryData(keys.providers, next);
      setMessage({ tone: "ok", text: "已保存。" });
    });
    if (go) void run("save", go);
  }

  function remove() {
    setConfirmDelete(false);
    void run("delete", async () => {
      const next = await api("deleteProvider", { params: { slot } });
      queryClient.setQueryData(keys.providers, next);
      setModels([]);
      setMessage({ tone: "ok", text: "已删除。" });
    });
  }

  const info = slotInfo[slot];
  return (
    <form className="card slot" onSubmit={save} aria-labelledby={`${id}-title`}>
      <div className="section-head">
        <h3 id={`${id}-title`}>{info.title}</h3>
        <span className="muted small-text">
          {saved ? `已配置 · ${formatRelative(saved.updatedAt)}` : "未配置"}
        </span>
      </div>
      <p className="muted small-text">{info.hint}</p>
      <fieldset disabled={busy !== null}>
        <label className="field">
          <span>服务商</span>
          <select
            value={form.provider}
            onChange={(e) => setForm({ ...form, provider: e.target.value as ProviderKind })}
          >
            {(Object.keys(providerLabels) as ProviderKind[]).map((p) => (
              <option key={p} value={p}>
                {providerLabels[p]}
              </option>
            ))}
          </select>
        </label>
        {needsBaseUrl ? (
          <label className="field">
            <span>接口地址</span>
            <input
              type="url"
              placeholder="https://api.example.com/v1"
              value={form.baseUrl}
              onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
            />
          </label>
        ) : null}
        <div className="field">
          <label htmlFor={`${id}-model`}>模型</label>
          <div className="inline-row">
            <input
              id={`${id}-model`}
              list={`${id}-models`}
              value={form.model}
              placeholder="模型名称"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setForm({ ...form, model: e.target.value })}
            />
            <button type="button" className="small" onClick={fetchModels}>
              {busy === "models" ? "获取中…" : "获取模型列表"}
            </button>
          </div>
          <datalist id={`${id}-models`}>
            {models.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </div>
        <label className="field">
          <span>Key</span>
          <input
            type="password"
            autoComplete="off"
            value={form.apiKey}
            placeholder={
              saved?.keyHint && keyReusable ? `已保存 ····${saved.keyHint}，留空则沿用` : "API Key"
            }
            onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
          />
        </label>
        <div className="actions">
          <button type="button" onClick={test}>
            {busy === "test" ? "测试中…" : "测试"}
          </button>
          <button type="submit" className="primary">
            {busy === "save" ? "保存中…" : "保存"}
          </button>
          {saved ? (
            <button type="button" className="danger-text" onClick={() => setConfirmDelete(true)}>
              {busy === "delete" ? "删除中…" : "删除"}
            </button>
          ) : null}
        </div>
      </fieldset>
      {message ? (
        <p
          className={`note note-${message.tone}`}
          role={message.tone === "error" ? "alert" : "status"}
        >
          {message.text}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirmDelete}
        title={`删除「${info.title}」的配置？`}
        body={
          <p>
            {slot === "llm"
              ? "删除后新视频不再生成笔记，已有的笔记保留。"
              : "删除后，这一栏的服务不再用于转录。"}
          </p>
        }
        confirmLabel="删除"
        onConfirm={remove}
        onClose={() => setConfirmDelete(false)}
      />
    </form>
  );
}

export function ProvidersSection() {
  const providers = useQuery(providersQuery);
  return (
    <section id="providers" className="settings-section" aria-labelledby="providers-title">
      <h2 id="providers-title">服务商</h2>
      <p className="muted">
        每个人用自己的 Key，费用各自承担。Key 加密保存，页面上只显示最后 4 位。
      </p>
      {providers.isPending ? <Loading /> : null}
      {providers.isError ? (
        <ErrorNote
          message={describeError(providers.error)}
          onRetry={() => void providers.refetch()}
        />
      ) : null}
      {providers.data ? (
        <div className="slots">
          {(["asr_primary", "asr_backup", "llm"] as const).map((slot) => (
            <SlotCard
              key={slot}
              slot={slot}
              saved={providers.data.slots.find((s) => s.slot === slot)}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}
