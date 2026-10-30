import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ProviderSlot, type Sponsorship, UpdateSponsorshipRequest } from "@verbatim/contract";
import { useId, useState } from "react";
import { api } from "../../api/client";
import { describeError, isApiError } from "../../api/errors";
import { keys, meQuery, providersQuery, sponsorshipQuery } from "../../api/queries";
import { ErrorNote, ProgressBar, Tag } from "../../components/common";
import { Dialog } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { toast } from "../../components/toast";
import { approxHours, formatMinutes, formatReset } from "../../lib/sponsorship";

const slotNames = [
  ["asr_primary", "语音识别（主）"],
  ["asr_backup", "语音识别（备用）"],
  ["llm", "AI 笔记"],
] as const satisfies readonly (readonly [ProviderSlot, string])[];

/** The allowance as typed: whole minutes within what the server takes, or null. */
function parseMinutes(text: string): number | null {
  if (!/^\d{1,6}$/.test(text.trim())) return null;
  const parsed = UpdateSponsorshipRequest.shape.monthlyMinutes.safeParse(Number(text));
  return parsed.success ? parsed.data : null;
}

const allowance = (minutes: number) => {
  const hours = approxHours(minutes);
  return hours ? `${minutes} 分钟（约 ${hours}）` : `${minutes} 分钟`;
};

/** This month, per person who ran on lent keys, most first. `who`: 你, or the lender by name. */
function Usage({ lending, who }: { lending: Sponsorship; who: string }) {
  const total = lending.usage.reduce((sum, u) => sum + u.minutes, 0);
  return (
    <>
      <h3 className="eyebrow system-head lend-usage-head">
        本月用量{lending.usage.length > 0 ? ` · 合计 ${formatMinutes(total)} 分钟` : ""}
      </h3>
      <div className="system-list">
        {lending.usage.length === 0 ? <p className="system-empty">这个月还没有人用过。</p> : null}
        {lending.usage.map((u) => (
          <div key={u.id} className="lend-user">
            <span className="audio-user-who">
              <b>
                <span className="audio-user-name" title={u.name}>
                  {u.name}
                </span>
              </b>
              <span className="ellipsis" title={u.email}>
                {u.email}
              </span>
            </span>
            <span className="lend-user-use">
              <span className="tabular">
                {formatMinutes(u.minutes)} / {lending.monthlyMinutes} 分钟
              </span>
              <ProgressBar
                value={Math.min(100, (u.minutes / lending.monthlyMinutes) * 100)}
                label={`${u.name} 本月用量`}
              />
            </span>
          </div>
        ))}
      </div>
      <p className="admin-hint system-hint">
        只算用{who}的 Key 转录的音频时长，AI 笔记不算；{formatReset(Date.now())} 清零。
      </p>
    </>
  );
}

/**
 * Admin: lend one's own provider keys to people who have not filled theirs, with a monthly cap on
 * transcription. Off until an admin turns it on, and turning it on asks first: it spends that
 * admin's own quota.
 */
export function SponsorshipAdmin() {
  const id = useId();
  const queryClient = useQueryClient();
  const me = useQuery(meQuery).data;
  const lending = useQuery(sponsorshipQuery);
  const mine = useQuery(providersQuery);
  /** The allowance being typed; null shows the saved one. */
  const [draft, setDraft] = useState<string | null>(null);
  /** The allowance to turn lending on with, while the page asks first. */
  const [asking, setAsking] = useState<number | null>(null);
  const save = useMutation({
    mutationFn: (body: { enabled: boolean; monthlyMinutes: number }) =>
      api("updateSponsorship", { body }),
    onSuccess: (next, body) => {
      const before = queryClient.getQueryData<Sponsorship>(keys.sponsorship);
      queryClient.setQueryData(keys.sponsorship, next);
      setAsking(null);
      setDraft(null);
      const was = before?.sponsor ?? null;
      toast.success(
        !body.enabled
          ? was
            ? `已关闭：没填 Key 的朋友不能再用${was.id === me?.id ? "你" : `「${was.name}」`}的 Key`
            : `已保存：每人每月 ${next.monthlyMinutes} 分钟`
          : was !== null && was.id === next.sponsor?.id
            ? `已改为每人每月 ${next.monthlyMinutes} 分钟`
            : "已打开：没填 Key 的朋友现在用你的 Key",
      );
    },
    onError: (e) => {
      setAsking(null);
      // The server says exactly why ("你还没有填语音识别（主）的 Key…").
      toast.error(
        isApiError(e, "validation_failed") && e.fromServer ? e.message : describeError(e),
      );
      void queryClient.invalidateQueries({ queryKey: keys.providers });
    },
  });

  const data = lending.data;
  const mySlots = mine.data?.slots.map((s) => s.slot);
  const on = data?.sponsor != null;
  const byMe = on && data?.sponsor?.id === me?.id;
  /**
   * Another admin lends: this one can switch it off, but the allowance is the lender's to change
   * (saving it would make whoever saves the lender).
   */
  const theirs = on && !byMe;
  /** Whether this admin has a key that can transcribe; undefined while not known. */
  const canLend = mySlots?.includes("asr_primary");
  /** Whose keys the page talks about: this admin's (你), unless another one lends theirs. */
  const who = theirs ? `「${data?.sponsor?.name}」` : "你";
  /** What is lent now, or what would be once this admin turns it on. */
  const lent = (on ? data?.slots : mySlots) ?? [];
  const shown = draft ?? String(data?.monthlyMinutes ?? "");
  const minutes = parseMinutes(shown);
  const changed = data !== undefined && minutes !== null && minutes !== data.monthlyMinutes;

  function toggle() {
    if (!data || save.isPending) return;
    const monthlyMinutes = minutes ?? data.monthlyMinutes;
    if (on) save.mutate({ enabled: false, monthlyMinutes });
    else setAsking(monthlyMinutes);
  }
  function saveMinutes() {
    if (!data || minutes === null || save.isPending || theirs) return;
    save.mutate({ enabled: on, monthlyMinutes: minutes });
  }

  return (
    <section className="system lend" aria-labelledby={id}>
      <h2 id={id} className="eyebrow system-head">
        把我的 Key 借给朋友用
      </h2>
      {lending.isError ? (
        <ErrorNote message={describeError(lending.error)} onRetry={() => void lending.refetch()} />
      ) : null}
      {data ? (
        <>
          {!on && canLend === false ? (
            <div className="note note-warn system-note">
              <Icon name="key" />
              <span className="note-text">
                你还没有填语音识别的 Key，没有可以借出的。填好以后再回来打开。
              </span>
              <Link to="/settings" hash="providers" className="btn btn-card btn-sm">
                去设置
              </Link>
            </div>
          ) : null}
          {byMe && canLend === false ? (
            <div className="note note-error system-note" role="alert">
              <Icon name="error" />
              <span className="note-text">
                你的「语音识别（主）」没有 Key 了：没填 Key 的朋友现在转录不了。
              </span>
              <Link to="/settings" hash="providers" className="btn btn-card btn-sm">
                去设置
              </Link>
            </div>
          ) : null}

          <div className="system-list">
            <button
              type="button"
              role="switch"
              aria-checked={on}
              className="switch-row system-row lend-switch"
              disabled={save.isPending || (!on && canLend !== true)}
              onClick={toggle}
            >
              <span className="lend-switch-text">
                <span className="system-label">朋友没填 Key 时，用{theirs ? who : "我"}的 Key</span>
                <span>
                  {on
                    ? byMe
                      ? "已打开，费用算在你的账户上"
                      : `由${who}打开，费用算在对方的账户上`
                    : "没有打开：每个人都要填自己的 Key 才能转录"}
                </span>
              </span>
              <span className="switch" aria-hidden="true" />
            </button>

            <div className="system-row lend-minutes-row">
              <label className="system-label" htmlFor={`${id}-minutes`}>
                每人每月可以转录
              </label>
              <span className="lend-minutes">
                <input
                  id={`${id}-minutes`}
                  className="input tabular"
                  type="number"
                  inputMode="numeric"
                  min={30}
                  max={100_000}
                  step={30}
                  value={shown}
                  aria-invalid={minutes === null}
                  aria-describedby={`${id}-minutes-hint`}
                  disabled={save.isPending || theirs}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && changed) saveMinutes();
                  }}
                />
                <span>分钟</span>
                {changed ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={save.isPending}
                    onClick={saveMinutes}
                  >
                    {save.isPending ? "保存中…" : "保存"}
                  </button>
                ) : null}
              </span>
              <span
                id={`${id}-minutes-hint`}
                className="lend-minutes-hint"
                data-bad={minutes === null}
              >
                {minutes === null
                  ? "填 10 到 100000 之间的整数"
                  : `${approxHours(minutes) ? `约 ${approxHours(minutes)}的音频` : "不到 1 小时的音频"}，用完后当月不能再用${who}的 Key 转录${theirs ? `；这个数由${who}来改` : ""}`}
              </span>
            </div>

            <div className="system-row lend-slots-row">
              <span className="system-label">{on ? "借出的服务" : "打开后会借出"}</span>
              <span className="lend-slots">
                {slotNames.map(([slot, name]) =>
                  lent.includes(slot) ? (
                    <Tag key={slot} tone="busy" icon="check">
                      {name}
                    </Tag>
                  ) : (
                    <Tag key={slot} tone="neutral" icon="close">
                      {name}
                      <span className="sr-only">（没有填，不借出）</span>
                    </Tag>
                  ),
                )}
              </span>
            </div>
          </div>

          {mySlots && (byMe || !on) && canLend && !mySlots.includes("llm") ? (
            <div className="note note-warn system-note">
              <Icon name="warning" />
              <span className="note-text">
                你没有填 LLM：朋友能转录，但没有 AI 笔记。想让他们也有笔记，就把 LLM 也填上。
              </span>
              <Link to="/settings" hash="providers" className="btn btn-card btn-sm">
                去设置
              </Link>
            </div>
          ) : null}
          <p className="admin-hint system-hint">
            朋友哪一栏没填 Key，哪一栏就用{who}的；他自己填了的那一栏用他自己的。Key
            只在服务器上使用，朋友看不到。
          </p>

          {on || data.usage.length > 0 ? <Usage lending={data} who={who} /> : null}
        </>
      ) : lending.isPending ? (
        <p className="system-list system-empty">加载中…</p>
      ) : null}

      <Dialog
        open={asking !== null}
        title="把你的 Key 借给朋友用？"
        icon="key"
        tone="warn"
        onClose={() => setAsking(null)}
      >
        <div className="dialog-body">
          没填 Key 的朋友转录和写笔记时会用你的 Key，费用算在你的账户上。转录每人每月最多{" "}
          {allowance(asking ?? 0)}，AI 笔记不限量。随时可以关掉。
        </div>
        <div className="dialog-actions">
          <button
            type="button"
            className="btn btn-gray"
            onClick={() => setAsking(null)}
            disabled={save.isPending}
          >
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={save.isPending}
            onClick={() =>
              asking !== null && save.mutate({ enabled: true, monthlyMinutes: asking })
            }
          >
            {save.isPending ? "处理中…" : "打开"}
          </button>
        </div>
      </Dialog>
    </section>
  );
}
