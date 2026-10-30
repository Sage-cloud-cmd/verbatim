import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type {
  ProviderDraft,
  ProviderKind,
  ProviderRefusal,
  ProviderSetting,
  ProviderSlot,
  ProviderTestResult,
} from "@verbatim/contract";
import { type FormEvent, useId, useState } from "react";
import { api } from "../../api/client";
import { describeError, describeTestFailure, isApiError } from "../../api/errors";
import { keys, meQuery, providersQuery, sponsorshipQuery } from "../../api/queries";
import { ErrorNote, LongText, ProgressBar } from "../../components/common";
import { Icon, type IconName } from "../../components/Icon";
import { Segmented } from "../../components/Segmented";
import { Field, Sheet } from "../../components/Sheet";
import { toast } from "../../components/toast";
import { formatRelative } from "../../lib/format";
import { type SponsoredView, sponsoredView } from "../../lib/sponsorship";

const slots = ["asr_primary", "asr_backup", "llm"] as const satisfies readonly ProviderSlot[];

const slotInfo: Record<ProviderSlot, { title: string; hint: string; icon: IconName }> = {
  asr_primary: { title: "语音识别（主）", hint: "转录时先用它。", icon: "graphic_eq" },
  asr_backup: {
    title: "语音识别（备用）",
    hint: "主服务失败时才用，可以不配。",
    icon: "settings_backup_restore",
  },
  llm: { title: "LLM（写笔记）", hint: "不配就只转录，不生成笔记。", icon: "edit_note" },
};

const providerLabels: Record<ProviderKind, string> = {
  dashscope: "阿里云百炼",
  siliconflow: "硅基流动",
  openai_compatible: "OpenAI 兼容",
};
const providerOptions = (Object.keys(providerLabels) as ProviderKind[]).map((value) => ({
  value,
  label: providerLabels[value],
}));

type Form = { provider: ProviderKind; baseUrl: string; model: string; apiKey: string };
/** `save-test`: the test 保存 runs first; `save`: the write itself. */
type Busy = "test" | "models" | "save-test" | "save" | "delete" | null;
/**
 * `forceFor`: the form this note offered 仍然保存 for. The offer lives inside the note, so it lapses
 * as soon as the note is replaced (a new test, fetch or submit) and only applies to that exact form.
 */
type Message = { tone: "ok" | "warn" | "error"; text: string; forceFor?: Form };

const formFrom = (s: ProviderSetting | undefined): Form =>
  s
    ? { provider: s.provider, baseUrl: s.baseUrl ?? "", model: s.model, apiKey: "" }
    : { provider: "dashscope", baseUrl: "", model: "", apiKey: "" };

const sameForm = (a: Form, b: Form) =>
  a.provider === b.provider &&
  a.baseUrl === b.baseUrl &&
  a.model === b.model &&
  a.apiKey === b.apiKey;

const tooMany = "操作太频繁：每分钟最多测试或获取模型列表 10 次，请稍后再试";
const messageIcon = { ok: "check_circle", warn: "warning", error: "error" } as const;

function errorText(e: unknown): string {
  // The server says exactly what is wrong ("接口地址不能包含查询参数", "请填写 Key").
  if (isApiError(e, "validation_failed") && e.fromServer) return e.message;
  return describeError(e, {
    limit_reached: tooMany,
    validation_failed: "填写的内容不符合要求，请检查接口地址、模型和 Key",
  });
}

const sentence = (text: string) => (/[。！？]$/.test(text) ? text : `${text}。`);

/**
 * One slot's editor, shown in a panel. Opens fresh from the stored setting each time. 保存 tests
 * first and only saves what passed; after a failed test the same form can be saved anyway.
 */
function SlotEditor({
  slot,
  saved,
  lending,
  onDone,
}: {
  slot: ProviderSlot;
  saved: ProviderSetting | undefined;
  /** This person's keys are lent to others (`Sponsorship`): deleting one takes it from them too. */
  lending: boolean;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const id = useId();
  const [form, setForm] = useState<Form>(() => formFrom(saved));
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const info = slotInfo[slot];

  const needsBaseUrl = form.provider === "openai_compatible";
  // A stored key is reused only while provider and base URL are unchanged.
  const keyReusable =
    saved !== undefined &&
    saved.provider === form.provider &&
    (saved.baseUrl ?? "") === (needsBaseUrl ? form.baseUrl.trim() : "");
  const forced = message?.forceFor !== undefined && sameForm(message.forceFor, form);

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
      setMessage({ tone: "error", text: errorText(e) });
    } finally {
      setBusy(null);
    }
  }

  /**
   * Why a test or model list failed. When the provider explained itself its words are shown;
   * otherwise a web page at the typed address usually means the API path (`/v1`) was left off.
   */
  function failureText({ reason, providerMessage }: ProviderRefusal): string {
    if (providerMessage !== undefined) {
      // It did answer, so "unreadable" or "unreachable" would misdescribe it; its words do not.
      if (reason === "invalid_response" || reason === "unreachable")
        return `服务商返回：${providerMessage}`;
      return `${describeTestFailure(reason)}。服务商返回：${providerMessage}`;
    }
    if (needsBaseUrl && reason === "invalid_response")
      return "接口地址返回的不是 API 数据：请确认填的是 API 地址（通常以 /v1 结尾），不是网站首页";
    return describeTestFailure(reason);
  }

  /**
   * Takes the address the server found the API at (the typed one plus `/v1`) and says so. A stored
   * key is tied to the old address, so when it was being reused it must be typed again to save.
   */
  function adoptBaseUrl(
    baseUrl: string | undefined,
    body: Pick<ProviderDraft, "apiKey">,
    outcome: Message,
  ): Message {
    if (baseUrl === undefined) return outcome;
    setForm((f) => ({ ...f, baseUrl }));
    const rekey = body.apiKey === undefined;
    return {
      tone: rekey ? "warn" : outcome.tone,
      text: `接口地址已补上 /v1（原地址打开的是网页，不是接口）。${outcome.text}${rekey ? "保存前请重新填写 Key。" : ""}`,
    };
  }

  function withDraft(then: (d: ProviderDraft) => Promise<void>) {
    const d = draft();
    if (typeof d === "string") {
      setMessage({ tone: "error", text: d });
      return null;
    }
    return () => then(d);
  }

  /** What a test found, as 测试 shows it. Shared with 保存 so the two cannot word it differently. */
  function testMessage(body: ProviderDraft, result: ProviderTestResult): Message {
    if (!result.ok) return { tone: "error", text: `测试失败：${failureText(result)}` };
    return adoptBaseUrl(
      result.baseUrl,
      body,
      result.modelMissing
        ? {
            tone: "warn",
            text: `Key 可用，但服务商的模型列表里没有「${body.model}」，请检查模型名称。`,
          }
        : { tone: "ok", text: "测试通过，可以使用。" },
    );
  }

  function test() {
    const go = withDraft(async (body) => {
      setMessage(testMessage(body, await api("testProvider", { params: { slot }, body })));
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
      if (!result.ok) {
        setMessage({ tone: "error", text: `获取模型列表失败：${failureText(result)}` });
        return;
      }
      setModels(result.models);
      setMessage(
        adoptBaseUrl(
          result.baseUrl,
          body,
          result.models.length === 0
            ? { tone: "warn", text: "服务商没有返回可用的模型。" }
            : {
                tone: "ok",
                text: `获取到 ${result.models.length} 个模型${result.filtered ? "（已按用途筛选）" : ""}，点一下即可选用。`,
              },
        ),
      );
    });
  }

  async function store(body: ProviderDraft, corrected: boolean) {
    setBusy("save");
    const next = await api("putProvider", { params: { slot }, body });
    queryClient.setQueryData(keys.providers, next);
    toast.success(`已保存「${info.title}」${corrected ? "，接口地址已补上 /v1" : ""}`);
    onDone();
  }

  /** Stops the save with `message` and lets the next submit of exactly `shown` skip the test. */
  function offerForce(shown: Form, message: Message) {
    setMessage({
      tone: message.tone,
      text: `${sentence(message.text)}如确认无误，可点「仍然保存」。`,
      forceFor: shown,
    });
  }

  /**
   * Saves only what passed a test, with the address the test found. Otherwise shows what 测试
   * would and offers 仍然保存, except when a corrected address needs the key typed again first.
   */
  async function testThenStore(body: ProviderDraft) {
    let result: ProviderTestResult;
    try {
      result = await api("testProvider", { params: { slot }, body });
    } catch (e) {
      // The shared limit on tests says nothing about this form, so saving anyway stays open.
      if (!isApiError(e, "limit_reached")) throw e;
      offerForce(form, { tone: "error", text: errorText(e) });
      return;
    }
    const corrected = result.ok ? result.baseUrl : undefined;
    const shown = corrected === undefined ? form : { ...form, baseUrl: corrected };
    const rekey = corrected !== undefined && body.apiKey === undefined;
    if (result.ok && !result.modelMissing && !rekey) {
      setForm(shown);
      await store({ ...body, baseUrl: corrected ?? body.baseUrl }, corrected !== undefined);
      return;
    }
    const message = testMessage(body, result); // also moves the form to `shown`
    if (rekey) setMessage(message);
    else offerForce(shown, message);
  }

  function save(event: FormEvent) {
    event.preventDefault();
    const go = withDraft((body) => (forced ? store(body, false) : testThenStore(body)));
    if (go) void run(forced ? "save" : "save-test", go);
  }

  function remove() {
    void run("delete", async () => {
      const next = await api("deleteProvider", { params: { slot } });
      queryClient.setQueryData(keys.providers, next);
      toast.success(`已删除「${info.title}」的配置`);
      onDone();
    });
  }

  return (
    <form className="sheet-form" onSubmit={save}>
      <fieldset disabled={busy !== null}>
        <Field label="服务商">
          <Segmented
            options={providerOptions}
            value={form.provider}
            onChange={(provider) => {
              setForm({ ...form, provider });
              setModels([]);
              setMessage(null);
            }}
            label="服务商"
            variant="field"
          />
        </Field>
        {needsBaseUrl ? (
          <Field label="接口地址" htmlFor={`${id}-url`}>
            <input
              id={`${id}-url`}
              className="input"
              type="url"
              placeholder="https://api.example.com/v1"
              value={form.baseUrl}
              onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
            />
          </Field>
        ) : null}
        <Field label="模型" htmlFor={`${id}-model`}>
          <div className="field-row">
            <input
              id={`${id}-model`}
              className="input mono"
              value={form.model}
              placeholder="模型名称"
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setForm({ ...form, model: e.target.value })}
            />
            <button type="button" className="field-button" onClick={fetchModels}>
              <Icon
                name={busy === "models" ? "progress_activity" : "list"}
                className={busy === "models" ? "spin" : undefined}
              />
              {busy === "models" ? "获取中…" : "获取模型列表"}
            </button>
          </div>
          {models.length > 0 ? (
            <div className="model-chips">
              {models.map((m) => (
                <button
                  key={m}
                  type="button"
                  className="model-chip"
                  title={m}
                  aria-pressed={m === form.model.trim()}
                  onClick={() => setForm({ ...form, model: m })}
                >
                  {m}
                </button>
              ))}
            </div>
          ) : null}
        </Field>
        <Field label="Key" htmlFor={`${id}-key`}>
          <input
            id={`${id}-key`}
            className="input"
            type="password"
            autoComplete="off"
            value={form.apiKey}
            placeholder={
              saved?.keyHint && keyReusable ? `已保存 ····${saved.keyHint}，留空则沿用` : "API Key"
            }
            onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
          />
        </Field>

        {message ? (
          <p
            className={`note note-${message.tone}`}
            role={message.tone === "error" ? "alert" : "status"}
          >
            <Icon name={messageIcon[message.tone]} />
            {/* The provider's own words can run long; four lines, then 展开全部. */}
            <LongText className="note-text" text={message.text} />
          </p>
        ) : null}

        {confirmDelete ? (
          <div className="confirm-inline">
            <span>
              {slot === "llm"
                ? "删除后新视频不再生成笔记，已有的笔记保留。"
                : "删除后，这一栏的服务不再用于转录。"}
              {lending ? "你正把 Key 借给朋友用：删除后，没填这一栏的朋友也用不了它。" : null}
            </span>
            <div>
              <button
                type="button"
                className="btn btn-card btn-sm"
                onClick={() => setConfirmDelete(false)}
              >
                取消
              </button>
              <button type="button" className="btn btn-danger btn-sm" onClick={remove}>
                {busy === "delete" ? "删除中…" : "删除配置"}
              </button>
            </div>
          </div>
        ) : null}

        <div className="sheet-actions">
          {saved && !confirmDelete ? (
            <button
              type="button"
              className="btn-text-danger"
              onClick={() => setConfirmDelete(true)}
            >
              删除
            </button>
          ) : null}
          <span className="spacer" />
          <button type="button" className="btn btn-gray" onClick={test}>
            {busy === "test" ? <span className="spinner small" /> : null}
            {busy === "test" ? "测试中…" : "测试"}
          </button>
          <button type="submit" className="btn btn-primary">
            {busy === "save-test"
              ? "测试中…"
              : busy === "save"
                ? "保存中…"
                : forced
                  ? "仍然保存"
                  : "保存"}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

/**
 * What lent keys give this person, above the list: calm while there is room, orange once the
 * month's allowance is gone.
 */
function SponsoredBanner({ view }: { view: SponsoredView }) {
  return (
    <div className="sponsored" data-tone={view.tone} role="status">
      <span className="sponsored-icon">
        <Icon name={view.tone === "used_up" ? "hourglass_empty" : "check_circle"} />
      </span>
      <span className="sponsored-text">
        <b>{view.title}</b>
        <span>{view.text}</span>
        {view.meter ? (
          <ProgressBar
            value={Math.min(100, (view.meter.used / view.meter.total) * 100)}
            label="本月已用"
          />
        ) : null}
      </span>
    </div>
  );
}

export function ProvidersSection() {
  const providers = useQuery(providersQuery);
  const me = useQuery(meQuery).data;
  // Only an admin can be the one who lends; nobody else may ask.
  const lendingState = useQuery({ ...sponsorshipQuery, enabled: me?.role === "admin" }).data;
  const lending = me !== undefined && lendingState?.sponsor?.id === me.id;
  const [open, setOpen] = useState<ProviderSlot | null>(null);
  const stored = (slot: ProviderSlot) => providers.data?.slots.find((s) => s.slot === slot);
  const editing = open ? stored(open) : undefined;
  const sponsored = providers.data?.sponsored ?? null;
  const view = sponsoredView(sponsored, providers.data?.slots.map((s) => s.slot) ?? [], Date.now());
  const isLent = (slot: ProviderSlot) => sponsored?.slots.includes(slot) ?? false;

  return (
    <section className="settings-part" aria-label="服务商">
      {view ? <SponsoredBanner view={view} /> : null}
      <p className="settings-hint">
        {view ? (
          "哪一栏填了自己的 Key，哪一栏就改用你自己的，费用自己承担。"
        ) : lending ? (
          <>
            你的 Key 现在也借给没填 Key 的朋友用，可以在<Link to="/admin">管理</Link>里调整。
          </>
        ) : (
          "每个人用自己的 Key，费用各自承担。"
        )}
        Key 加密保存，只显示最后 4 位。
      </p>
      {providers.isError ? (
        <ErrorNote
          message={describeError(providers.error)}
          onRetry={() => void providers.refetch()}
        />
      ) : null}
      <div className="group">
        {slots.map((slot) => {
          const s = stored(slot);
          const info = slotInfo[slot];
          const lent = s === undefined && isLent(slot);
          const spent = lent && slot !== "llm" && view?.tone === "used_up";
          return (
            <button
              key={slot}
              type="button"
              className="group-row"
              disabled={!providers.data}
              onClick={() => setOpen(slot)}
            >
              <span className="group-icon" data-on={s !== undefined || (lent && !spent)}>
                <Icon name={info.icon} />
              </span>
              <span className="group-text">
                <b>{info.title}</b>
                {s ? (
                  <span title={s.baseUrl ? `${s.model}\n${s.baseUrl}` : s.model}>
                    {`${providerLabels[s.provider]} · ${s.model}${s.keyHint ? ` · ····${s.keyHint}` : ""}`}
                  </span>
                ) : lent ? (
                  <span>也可以填自己的 Key</span>
                ) : (
                  <span>{info.hint}</span>
                )}
              </span>
              <span
                className="group-status"
                data-on={s !== undefined || (lent && !spent)}
                data-tone={spent ? "warn" : undefined}
              >
                {providers.isPending
                  ? ""
                  : s
                    ? "已配置"
                    : spent
                      ? "本月已用完"
                      : lent
                        ? "站长提供"
                        : "未配置"}
              </span>
              <Icon name="chevron_right" className="group-chevron" />
            </button>
          );
        })}
      </div>
      <p className="settings-foot">
        备用语音识别只在主服务失败时使用
        {isLent("llm") ? "。" : "；不配 LLM 就只转录，不生成笔记。"}
      </p>

      <Sheet
        open={open !== null}
        title={open ? slotInfo[open].title : ""}
        subtitle={
          open
            ? `${slotInfo[open].hint}${editing ? ` 上次保存于${formatRelative(editing.updatedAt)}。` : ""}${
                !editing && isLent(open)
                  ? " 现在用的是站长提供的；填了自己的 Key，这一栏就改用你自己的。"
                  : ""
              }`
            : undefined
        }
        onClose={() => setOpen(null)}
      >
        {open ? (
          <SlotEditor slot={open} saved={editing} lending={lending} onDone={() => setOpen(null)} />
        ) : null}
      </Sheet>
    </section>
  );
}
