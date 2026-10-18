import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ProviderDraft,
  ProviderRefusal,
  ProviderSetting,
  ProviderSlot,
  ProviderTestResult,
} from "@verbatim/contract";
import {
  hostOwner,
  typedBaseUrl,
  type Vendor,
  type VendorUse,
  vendorOf,
  vendorsFor,
} from "@verbatim/core";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { api } from "../../api/client";
import { describeError, describeTestFailure, isApiError } from "../../api/errors";
import { keys, providersQuery } from "../../api/queries";
import { ErrorNote, LongText } from "../../components/common";
import { Icon, type IconName } from "../../components/Icon";
import { Field, Sheet, Switch, useSheetGuard } from "../../components/Sheet";
import { markSessionExpired } from "../../components/status";
import { toast } from "../../components/toast";
import { formatRelative } from "../../lib/format";

const slots = ["asr_primary", "asr_backup", "llm"] as const satisfies readonly ProviderSlot[];

const slotInfo: Record<ProviderSlot, { title: string; hint: string; icon: IconName }> = {
  asr_primary: { title: "语音识别（主）", hint: "转录时先用它。", icon: "graphic_eq" },
  asr_backup: {
    title: "语音识别（备用）",
    hint: "主服务失败时才用，可以不配。",
    icon: "settings_backup_restore",
  },
  llm: { title: "写笔记的模型", hint: "不配就只转录，不生成笔记。", icon: "edit_note" },
};

const purposeOf = (slot: ProviderSlot): VendorUse => (slot === "llm" ? "llm" : "asr");

/** The menu's last choice: an address the person types, for anyone not listed. */
const OTHER = "other";

/**
 * The listed vendor a stored setting shows as in this slot's menu, or null when it is a typed
 * address (or a vendor this slot does not offer, which is edited as a typed address too).
 */
function listedVendor(slot: ProviderSlot, setting: ProviderSetting): Vendor | null {
  const vendor = vendorOf(setting);
  return vendor?.uses.includes(purposeOf(slot)) ? vendor : null;
}

/** Who a stored setting is with, for the list: the vendor's name, or the typed address's host. */
function settingName(setting: ProviderSetting): string {
  const vendor = vendorOf(setting);
  if (vendor) return vendor.name;
  // A vendor's dedicated address reads as the vendor, not as a long host name.
  const owner = hostOwner(setting.baseUrl);
  if (owner) return `${owner}（自填地址）`;
  try {
    return new URL(setting.baseUrl ?? "").host;
  } catch {
    return "其他接口";
  }
}

/** `vendor`: a listed vendor's id, or `OTHER` with the typed `baseUrl`. */
type Form = { vendor: string; baseUrl: string; model: string; apiKey: string; speakers: boolean };
/** `save-test`: the test 保存 runs first; `save`: the write itself. */
type Busy = "test" | "models" | "save-test" | "save" | "delete" | null;
/** The waits on a provider (up to 20 seconds), which 取消 can end; a write is over at once. */
const cancellable = (busy: Busy) => busy === "test" || busy === "models" || busy === "save-test";
/**
 * `forceFor`: the form this note offered 仍然保存 for. The offer lives inside the note, so it lapses
 * as soon as the note is replaced (a new test, fetch or submit) and only applies to that exact form.
 */
type Message = { tone: "ok" | "warn" | "error"; text: string; forceFor?: Form };

/**
 * The form for `vendorId` in a slot: what is stored when that is the stored vendor, otherwise
 * empty except for the model a vendor has exactly one sensible answer for.
 */
function formFor(slot: ProviderSlot, saved: ProviderSetting | undefined, vendorId: string): Form {
  const blank = { vendor: vendorId, baseUrl: "", apiKey: "", speakers: false };
  if (saved) {
    const stored = listedVendor(slot, saved);
    if ((stored?.id ?? OTHER) === vendorId) {
      return {
        ...blank,
        baseUrl: stored ? "" : (saved.baseUrl ?? ""),
        model: saved.model,
        speakers: saved.speakers,
      };
    }
  }
  const vendor = vendorsFor(purposeOf(slot)).find((v) => v.id === vendorId);
  return { ...blank, model: vendor?.model?.[purposeOf(slot)] ?? "" };
}

function formFrom(slot: ProviderSlot, saved: ProviderSetting | undefined): Form {
  const first = vendorsFor(purposeOf(slot))[0]?.id ?? OTHER;
  return formFor(slot, saved, saved ? (listedVendor(slot, saved)?.id ?? OTHER) : first);
}

const sameForm = (a: Form, b: Form) =>
  a.vendor === b.vendor &&
  a.baseUrl === b.baseUrl &&
  a.model === b.model &&
  a.apiKey === b.apiKey &&
  a.speakers === b.speakers;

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

/** A refusal on one line of the list: the reason without its HTTP code in brackets. */
const refusalLine = (detail: string) =>
  detail.split("；")[0]?.replace(/（HTTP [^）]*）$/, "") ?? detail;

const sentence = (text: string) => (/[。！？]$/.test(text) ? text : `${text}。`);

/**
 * The answer to `request`, unless `signal` was aborted meanwhile: then it throws like the aborted
 * request itself would, also when the answer was already on its way back.
 */
async function unlessAborted<T>(signal: AbortSignal, request: Promise<T>): Promise<T> {
  const answer = await request;
  signal.throwIfAborted();
  return answer;
}

/**
 * One slot's editor, shown in a panel. Opens fresh from the stored setting each time. 保存 tests
 * first and only saves what passed; after a failed test the same form can be saved anyway.
 */
function SlotEditor({
  slot,
  saved,
  others,
  onDone,
}: {
  slot: ProviderSlot;
  saved: ProviderSetting | undefined;
  /** What the person's other slots have stored, in the list's order. */
  others: ProviderSetting[];
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const id = useId();
  const [form, setForm] = useState<Form>(() => formFrom(slot, saved));
  // A pasted key brings the space, tab or line break around it along; only those is no key.
  const apiKey = form.apiKey.trim();
  // A long key pasted in is a chore to fetch again: Esc and the close button ask first.
  useSheetGuard(apiKey !== "" ? "刚填的 Key 还没有保存。" : null);
  const [busy, setBusy] = useState<Busy>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** The eye: the typed key in plain sight, to see what was pasted. */
  const [showKey, setShowKey] = useState(false);
  const info = slotInfo[slot];
  /**
   * The address and model left under each choice of the menu while this panel is open: looking at
   * another vendor and coming back (to 「其他」 above all) finds them as they were typed.
   */
  const leftUnder = useRef(new Map<string, Pick<Form, "baseUrl" | "model">>());
  /**
   * What this editor is waiting for. 取消 aborts it, and so does the editor going away: an answer
   * that comes late must not save what the person walked away from, nor close the panel they
   * have open by then.
   */
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => () => inFlight.current?.abort(), []);

  const vendors = vendorsFor(purposeOf(slot));
  const vendor = vendors.find((v) => v.id === form.vendor) ?? null;
  const provider = vendor?.provider ?? "openai_compatible";
  // Telling who speaks when is a second paid pass that only 百炼 offers.
  const offersSpeakers = slot !== "llm" && provider === "dashscope";
  // Only an address the person typed is shown and checked; a listed vendor's is fixed.
  const needsBaseUrl = vendor === null;
  // A typed one is taken the way people write it: `api.example.com/v1` means https.
  const baseUrl = vendor ? vendor.baseUrl : typedBaseUrl(form.baseUrl);
  /** Whether a stored setting is for exactly what the form points at (the server's own rule). */
  const storedForThis = (stored: ProviderSetting) =>
    stored.provider === provider && (stored.baseUrl ?? "") === (baseUrl?.replace(/\/+$/, "") ?? "");
  // A stored key is reused only while provider and base URL are unchanged.
  const keyReusable = saved !== undefined && storedForThis(saved);
  // One key per vendor: with none of this slot's to reuse, the key another slot has stored for
  // the same vendor is offered, so it is not pasted a second time. The server checks it again.
  const lender = keyReusable ? undefined : others.find(storedForThis);
  const forced = message?.forceFor !== undefined && sameForm(message.forceFor, form);

  /**
   * The form as a contract draft, or a message saying what is missing. Listing models happens
   * before a model is chosen, so `requireModel = false` skips that check (the field is not sent).
   */
  function draft(requireModel = true): ProviderDraft | string {
    const model = form.model.trim();
    if (needsBaseUrl && baseUrl === null) return "请填写接口地址，例如 https://api.example.com/v1";
    if (requireModel && !/^[\x20-\x7e]{1,100}$/.test(model))
      return "请填写模型名称（英文、数字和符号，最多 100 个字符）";
    if (!apiKey && !keyReusable && !lender)
      return saved ? "换了服务商或接口地址，需要重新填写 Key" : "请填写 Key";
    return {
      provider,
      baseUrl: provider === "openai_compatible" ? baseUrl : null,
      model,
      ...(apiKey ? { apiKey } : lender ? { keyFrom: lender.slot } : {}),
      ...(offersSpeakers ? { speakers: form.speakers } : {}),
    };
  }

  async function run(kind: Exclude<Busy, null>, action: (signal: AbortSignal) => Promise<void>) {
    const controller = new AbortController();
    inFlight.current = controller;
    setBusy(kind);
    setMessage(null);
    try {
      await action(controller.signal);
    } catch (e) {
      // Signed out meanwhile: a sentence in the form is a dead end, so the page stops and asks to
      // sign in again, as it does for every other request.
      if (isApiError(e, "unauthorized")) markSessionExpired();
      // Cancelled, or the panel is gone: there is nothing to report and nobody to report it to.
      if (!controller.signal.aborted) setMessage({ tone: "error", text: errorText(e) });
    } finally {
      // A cancelled run ending late must not end the busy state of the run started after it.
      if (inFlight.current === controller) {
        inFlight.current = null;
        setBusy(null);
      }
    }
  }

  /** Stops waiting for the provider and gives the form back as it was typed. */
  function cancel() {
    inFlight.current?.abort();
    inFlight.current = null;
    setBusy(null);
  }

  /**
   * Why a test or model list failed. When the provider explained itself its words are shown;
   * otherwise a web page at the typed address usually means the API path (`/v1`) was left off.
   */
  function failureText({ reason, providerMessage }: ProviderRefusal): string {
    // With a listed vendor there is no 接口地址 on the form to blame: its name is used instead.
    const described = describeTestFailure(reason, vendor?.name);
    if (providerMessage !== undefined) {
      // It did answer, so "unreadable" or "unreachable" would misdescribe it; its words do not.
      if (reason === "invalid_response" || reason === "unreachable")
        return `服务商返回：${providerMessage}`;
      return `${described}。服务商返回：${providerMessage}`;
    }
    if (needsBaseUrl && reason === "invalid_response")
      return "接口地址返回的不是 API 数据：请确认填的是 API 地址（通常以 /v1 结尾），不是网站首页";
    return described;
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

  function withDraft(then: (d: ProviderDraft, signal: AbortSignal) => Promise<void>) {
    const d = draft();
    if (typeof d === "string") {
      setMessage({ tone: "error", text: d });
      return null;
    }
    return (signal: AbortSignal) => then(d, signal);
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
        : {
            tone: "ok",
            text: result.heard
              ? `测试通过：${slot === "llm" ? "模型回复" : "识别出"}「${result.heard}」。`
              : "测试通过，可以使用。",
          },
    );
  }

  function test() {
    const go = withDraft(async (body, signal) => {
      const result = await unlessAborted(
        signal,
        api("testProvider", { params: { slot }, body }, { signal }),
      );
      setMessage(testMessage(body, result));
    });
    if (go) void run("test", go);
  }

  function fetchModels() {
    const body = draft(false);
    if (typeof body === "string") {
      setMessage({ tone: "error", text: body });
      return;
    }
    void run("models", async (signal) => {
      const { model: _unused, ...withoutModel } = body;
      const result = await unlessAborted(
        signal,
        api("listProviderModels", { params: { slot }, body: withoutModel }, { signal }),
      );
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

  /**
   * The write itself, started only by an editor that is still there (the test before it stops at
   * `unlessAborted`). Once started it is not aborted: whether it reached the server could not be
   * told, so it finishes and the list shows it. Only an editor still there closes its panel.
   */
  async function store(body: ProviderDraft, corrected: boolean, signal: AbortSignal) {
    setBusy("save");
    const next = await api("putProvider", { params: { slot }, body });
    queryClient.setQueryData(keys.providers, next);
    toast.success(`已保存「${info.title}」${corrected ? "，接口地址已补上 /v1" : ""}`);
    if (!signal.aborted) onDone();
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
  async function testThenStore(body: ProviderDraft, signal: AbortSignal) {
    let result: ProviderTestResult;
    try {
      result = await unlessAborted(
        signal,
        api("testProvider", { params: { slot }, body }, { signal }),
      );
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
      await store({ ...body, baseUrl: corrected ?? body.baseUrl }, corrected !== undefined, signal);
      return;
    }
    const message = testMessage(body, result); // also moves the form to `shown`
    if (rekey) setMessage(message);
    else offerForce(shown, message);
  }

  function save(event: FormEvent) {
    event.preventDefault();
    const go = withDraft((body, signal) =>
      forced ? store(body, false, signal) : testThenStore(body, signal),
    );
    if (go) void run(forced ? "save" : "save-test", go);
  }

  function remove() {
    void run("delete", async (signal) => {
      const next = await api("deleteProvider", { params: { slot } });
      queryClient.setQueryData(keys.providers, next);
      toast.success(`已删除「${info.title}」的配置`);
      if (!signal.aborted) onDone();
    });
  }

  return (
    // noValidate: what is wrong is said by this form, in one way, not by the browser's own bubble.
    <form className="sheet-form" noValidate onSubmit={save}>
      <fieldset disabled={busy !== null}>
        {saved?.refused ? (
          <p className="note note-error" role="status">
            <Icon name="error" />
            <LongText
              className="note-text"
              text={`${formatRelative(saved.refused.at)}转录时被拒：${saved.refused.detail}。处理好以后保存一次，这条提示就会消失。`}
            />
          </p>
        ) : null}
        <Field label="服务商" htmlFor={`${id}-vendor`}>
          <div className="select">
            <select
              id={`${id}-vendor`}
              className="input"
              value={form.vendor}
              onChange={(e) => {
                leftUnder.current.set(form.vendor, { baseUrl: form.baseUrl, model: form.model });
                // The key stays: it may have been pasted before the vendor was picked.
                setForm({
                  ...formFor(slot, saved, e.target.value),
                  ...leftUnder.current.get(e.target.value),
                  apiKey: form.apiKey,
                });
                setModels([]);
                setMessage(null);
              }}
            >
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
              <option value={OTHER}>其他（自己填接口地址）</option>
            </select>
            <Icon name="expand_more" />
          </div>
        </Field>
        {needsBaseUrl ? (
          <Field label="接口地址（OpenAI 兼容）" htmlFor={`${id}-url`}>
            <input
              id={`${id}-url`}
              className="input"
              type="url"
              placeholder="https://api.example.com/v1"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              value={form.baseUrl}
              onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
            />
          </Field>
        ) : null}
        <Field label="Key" htmlFor={`${id}-key`}>
          <div className="field-row">
            {/* Not a password field: to those the browser offers the saved login password, and
                after a save it asks to keep the key as this site's password. A text field hidden
                by CSS instead, and marked as none of a password manager's business. */}
            <input
              id={`${id}-key`}
              className={form.apiKey !== "" && !showKey ? "input key-masked" : "input"}
              type="text"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              data-1p-ignore
              data-lpignore="true"
              value={form.apiKey}
              placeholder={
                saved?.keyHint && keyReusable
                  ? `已保存 ····${saved.keyHint}，留空则沿用`
                  : lender
                    ? `留空则沿用${lender.keyHint ? ` ····${lender.keyHint}` : ""}（${slotInfo[lender.slot].title}）`
                    : "API Key"
              }
              onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
            />
            <button
              type="button"
              className="field-button"
              aria-label={showKey ? "隐藏 Key" : "显示 Key"}
              title={showKey ? "隐藏 Key" : "显示 Key"}
              aria-pressed={showKey}
              onClick={() => setShowKey((shown) => !shown)}
            >
              <Icon name={showKey ? "visibility_off" : "visibility"} />
            </button>
          </div>
        </Field>
        <Field label="模型" htmlFor={`${id}-model`}>
          <div className="field-row">
            <input
              id={`${id}-model`}
              className="input mono"
              value={form.model}
              placeholder="模型名称"
              autoComplete="off"
              autoCapitalize="none"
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

        {offersSpeakers ? (
          <div className="speakers-switch">
            <Switch
              label="区分说话人"
              checked={form.speakers}
              onChange={(speakers) => setForm({ ...form, speakers })}
            />
            <p className="settings-hint">
              访谈、对谈这类多人视频才需要。开了会把整段音频另外再识别一遍，费用约多一倍；学丞课程始终不分。
            </p>
          </div>
        ) : null}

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
      </fieldset>

      {/* Outside the fieldset: 取消 has to work while everything else is disabled. */}
      <div className="sheet-actions">
        {saved && !confirmDelete && !cancellable(busy) ? (
          <button
            type="button"
            className="btn-text-danger"
            disabled={busy !== null}
            onClick={() => setConfirmDelete(true)}
          >
            删除
          </button>
        ) : null}
        <span className="spacer" />
        {cancellable(busy) ? (
          <button type="button" className="btn btn-gray" onClick={cancel}>
            取消
          </button>
        ) : null}
        <button type="button" className="btn btn-gray" disabled={busy !== null} onClick={test}>
          {busy === "test" ? <span className="spinner small" /> : null}
          {busy === "test" ? "测试中…" : "测试"}
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy !== null}>
          {busy === "save-test"
            ? "测试中…"
            : busy === "save"
              ? "保存中…"
              : forced
                ? "仍然保存"
                : "保存"}
        </button>
      </div>
    </form>
  );
}

export function ProvidersSection() {
  const providers = useQuery(providersQuery);
  const [open, setOpen] = useState<ProviderSlot | null>(null);
  const stored = (slot: ProviderSlot) => providers.data?.slots.find((s) => s.slot === slot);
  const editing = open ? stored(open) : undefined;

  return (
    <section className="settings-part" aria-label="服务商">
      <p className="settings-hint">
        每个人用自己的 Key，费用各自承担。Key 加密保存，只显示最后 4 位。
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
          return (
            <button
              key={slot}
              type="button"
              className="group-row"
              disabled={!providers.data}
              onClick={() => setOpen(slot)}
            >
              <span className="group-icon" data-on={s !== undefined}>
                <Icon name={info.icon} />
              </span>
              <span className="group-text">
                <b>{info.title}</b>
                {s ? (
                  <span title={s.baseUrl ? `${s.model}\n${s.baseUrl}` : s.model}>
                    {`${settingName(s)} · ${s.model}${s.keyHint ? ` · ····${s.keyHint}` : ""}`}
                  </span>
                ) : (
                  <span>{info.hint}</span>
                )}
                {s?.refused ? (
                  <span className="group-refused" title={s.refused.detail}>
                    {`${formatRelative(s.refused.at)}被拒：${refusalLine(s.refused.detail)}`}
                  </span>
                ) : null}
              </span>
              <span
                className="group-status"
                data-on={s !== undefined}
                data-refused={s?.refused ? "true" : undefined}
              >
                {providers.isPending ? "" : s?.refused ? "被拒" : s ? "已配置" : "未配置"}
              </span>
              <Icon name="chevron_right" className="group-chevron" />
            </button>
          );
        })}
      </div>
      <p className="settings-foot">
        备用语音识别只在主服务失败时使用；不配写笔记的模型就只转录，不生成笔记。
      </p>

      <Sheet
        open={open !== null}
        title={open ? slotInfo[open].title : ""}
        subtitle={
          open
            ? `${slotInfo[open].hint}${editing ? ` 上次保存于${formatRelative(editing.updatedAt)}。` : ""}`
            : undefined
        }
        onClose={() => setOpen(null)}
      >
        {open ? (
          <SlotEditor
            key={open}
            slot={open}
            saved={editing}
            others={slots.flatMap((other) => (other === open ? [] : (stored(other) ?? [])))}
            onDone={() => setOpen(null)}
          />
        ) : null}
      </Sheet>
    </section>
  );
}
