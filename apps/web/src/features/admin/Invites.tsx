import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type AdminInvite, CreateInviteRequest, type InviteState } from "@verbatim/contract";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { api } from "../../api/client";
import { describeError } from "../../api/errors";
import { invitesQuery, keys } from "../../api/queries";
import { CopyButton } from "../../components/CopyButton";
import { ErrorNote, Tag } from "../../components/common";
import { ConfirmDialog } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Field, Sheet } from "../../components/Sheet";
import { toast } from "../../components/toast";
import { type Tone, truncate } from "../../lib/format";
import { inviteWords, validFor } from "./inviteWords";

type NewInvite = { maxUses: number; expiresInDays: number; note?: string };

const inviteErrors = {
  forbidden: "只有管理员可以操作",
  not_found: "这个邀请已经不在了",
  validation_failed: "人数要在 1 到 50 之间，有效期 1 到 30 天，备注最多 100 个字",
};

/**
 * Whether new accounts continue into DeepTutor, for the wording of what is sent. Asked from the
 * DeepTutor status route; until that answers (or where there is no DeepTutor) the words say Verbatim.
 */
function useDeepTutor(): boolean {
  const status = useQuery({
    queryKey: ["deeptutor", "enabled"],
    queryFn: ({ signal }) => api("deeptutorStatus", {}, { signal }),
    staleTime: 5 * 60_000,
    retry: false,
  });
  return status.data?.enabled ?? false;
}

function useCreateInvite(onMade: (invite: AdminInvite) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Partial<NewInvite>) => api("createInvite", { body }),
    onSuccess: (invite) => {
      onMade(invite);
      void queryClient.invalidateQueries({ queryKey: keys.invites });
    },
  });
}

// ---------------------------------------------------------------- the QR code

type Qr = { size: number; path: string };
/** Light modules around the code, which scanners need to find it. */
const QUIET = 4;

/** The link as a QR code, for someone sitting next to you. The library loads when first shown. */
function QrCode({ text }: { text: string }) {
  const [qr, setQr] = useState<Qr | null>(null);
  useEffect(() => {
    let live = true;
    setQr(null);
    void Promise.all([import("lean-qr"), import("lean-qr/extras/svg")])
      .then(([{ correction, generate }, { toSvgPath }]) => {
        const code = generate(text, { minCorrectionLevel: correction.M });
        if (live) setQr({ size: code.size, path: toSvgPath(code) });
      })
      .catch(() => {
        // No picture then: the link and the words above still work.
      });
    return () => {
      live = false;
    };
  }, [text]);
  const side = (qr?.size ?? 0) + 2 * QUIET;
  return (
    <figure className="invite-qr">
      {qr ? (
        <svg
          viewBox={`${-QUIET} ${-QUIET} ${side} ${side}`}
          shapeRendering="crispEdges"
          role="img"
          aria-label="邀请链接的二维码"
        >
          <path d={qr.path} />
        </svg>
      ) : (
        <span className="invite-qr-wait" aria-hidden="true" />
      )}
      <figcaption>坐在旁边的朋友，用相机或微信扫一扫就能打开</figcaption>
    </figure>
  );
}

// ---------------------------------------------------------------- the sheet

/** Another invitation with numbers of one's own choosing. */
function AnotherInvite({ onMade }: { onMade: (invite: AdminInvite) => void }) {
  const id = useId();
  const [maxUses, setMaxUses] = useState("10");
  const [days, setDays] = useState("7");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = useCreateInvite((invite) => {
    setNote("");
    onMade(invite);
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const parsed = CreateInviteRequest.safeParse({
      maxUses: Number(maxUses),
      expiresInDays: Number(days),
      note: note.trim() || undefined,
    });
    if (!parsed.success) return setError(inviteErrors.validation_failed);
    create.mutate(parsed.data, { onError: (e) => setError(describeError(e, inviteErrors)) });
  }

  return (
    <form className="invite-another" onSubmit={submit}>
      <fieldset disabled={create.isPending}>
        <div className="invite-numbers">
          <Field label="几个人能用（1–50）" htmlFor={`${id}-uses`}>
            <input
              id={`${id}-uses`}
              className="input"
              type="number"
              inputMode="numeric"
              min={1}
              max={50}
              value={maxUses}
              onChange={(e) => setMaxUses(e.target.value)}
            />
          </Field>
          <Field label="几天内有效（1–30）" htmlFor={`${id}-days`}>
            <input
              id={`${id}-days`}
              className="input"
              type="number"
              inputMode="numeric"
              min={1}
              max={30}
              value={days}
              onChange={(e) => setDays(e.target.value)}
            />
          </Field>
        </div>
        <Field label="备注（选填，只有你看得到）" htmlFor={`${id}-note`}>
          <input
            id={`${id}-note`}
            className="input"
            maxLength={100}
            placeholder="比如：读书会"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
        {error ? (
          <p className="note note-error" role="alert">
            <Icon name="error" />
            <span className="note-text">{error}</span>
          </p>
        ) : null}
        <button type="submit" className="btn btn-tinted">
          {create.isPending ? "正在生成…" : "按这个再建一个"}
        </button>
      </fieldset>
    </form>
  );
}

/** One invitation, ready to hand out: the link, the words to send with it, and its QR code. */
function InviteShare({
  invite,
  onMade,
}: {
  invite: AdminInvite;
  onMade: (invite: AdminInvite) => void;
}) {
  const id = useId();
  const deeptutor = useDeepTutor();
  const [more, setMore] = useState(false);
  const words = inviteWords(invite, deeptutor);
  // Mounted anew for each invitation. One made with the form below takes the place of the one
  // shown while the sheet is scrolled down to that form: back to the top, where its link is.
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    top.current?.closest("dialog")?.scrollTo({ top: 0 });
  }, []);
  // The buttons say 已复制 themselves: a toast would sit under the sheet.
  return (
    <div ref={top} className="sheet-form invite-share">
      <Field label="邀请链接">
        <div className="copy-row">
          <code>{invite.url}</code>
          <CopyButton text={invite.url} label="复制链接" />
        </div>
      </Field>
      <Field label="发给朋友的话">
        <p className="invite-words">{words}</p>
      </Field>
      <CopyButton text={words} label="复制邀请的话" className="btn btn-primary invite-copy" />
      <QrCode text={invite.url} />
      <button
        type="button"
        className="invite-more"
        aria-expanded={more}
        aria-controls={`${id}-more`}
        onClick={() => setMore((m) => !m)}
      >
        改人数和有效期
        <Icon name="expand_more" />
      </button>
      <div id={`${id}-more`} className="reveal" data-open={more} inert={!more}>
        <div>
          <AnotherInvite onMade={onMade} />
        </div>
      </div>
    </div>
  );
}

const sharing = (invite: AdminInvite) =>
  `这个链接 ${invite.maxUses} 个人能用，${validFor(invite.expiresAt)}。发到群里，朋友打开后填名字、邮箱、设个密码就能用。`;

/**
 * The way to bring a friend in: one tap makes an invitation with the usual numbers (10 people,
 * 7 days) and opens it, ready to send.
 */
export function InviteFriends() {
  const [invite, setInvite] = useState<AdminInvite | null>(null);
  const [open, setOpen] = useState(false);
  const create = useCreateInvite((made) => {
    setInvite(made);
    setOpen(true);
  });
  return (
    <>
      <button
        type="button"
        className="btn btn-primary admin-new"
        disabled={create.isPending}
        onClick={() =>
          create.mutate({}, { onError: (e) => toast.error(describeError(e, inviteErrors)) })
        }
      >
        <Icon name="person_add" />
        {create.isPending ? "正在生成…" : "邀请朋友"}
      </button>
      <Sheet
        open={open}
        title="邀请朋友"
        subtitle={invite ? sharing(invite) : undefined}
        onClose={() => setOpen(false)}
      >
        {invite ? <InviteShare key={invite.id} invite={invite} onMade={setInvite} /> : null}
      </Sheet>
    </>
  );
}

// ---------------------------------------------------------------- the list

const states: Record<InviteState, { label: string; tone: Tone }> = {
  open: { label: "可用", tone: "busy" },
  used_up: { label: "名额已满", tone: "neutral" },
  expired: { label: "已过期", tone: "neutral" },
  revoked: { label: "已停用", tone: "neutral" },
};

const monthDay = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" });

/** What to call an invitation: its note, else the day it was made. */
const titleOf = (invite: AdminInvite) =>
  invite.note ?? `${monthDay.format(new Date(invite.createdAt))}建的邀请`;

function InviteRow({ invite, onRevoke }: { invite: AdminInvite; onRevoke: () => void }) {
  const live = invite.state === "open";
  const names = invite.joined.map((person) => truncate(person.name, 12)).join("、");
  return (
    <div className="invite" data-live={live}>
      <div className="invite-what">
        <b>
          <span className="invite-title" title={titleOf(invite)}>
            {titleOf(invite)}
          </span>
          <Tag tone={states[invite.state].tone}>{states[invite.state].label}</Tag>
        </b>
        <span className="invite-facts tabular">
          已加入 {invite.uses}/{invite.maxUses}
          {live ? ` · ${validFor(invite.expiresAt)}` : ""}
        </span>
        {names ? (
          <span className="invite-names" title={invite.joined.map((p) => p.name).join("、")}>
            {names}
          </span>
        ) : null}
      </div>
      {live ? (
        <div className="invite-actions">
          <CopyButton
            text={invite.url}
            label="复制链接"
            toastText="链接已复制"
            className="btn btn-sm btn-gray"
          />
          <button type="button" className="btn btn-sm btn-danger-soft" onClick={onRevoke}>
            停用
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Every invitation on the site: who came through each, its link again, and a way to stop it. */
export function InvitesAdmin() {
  const id = useId();
  const queryClient = useQueryClient();
  const invites = useQuery(invitesQuery);
  const [revoking, setRevoking] = useState<AdminInvite | null>(null);
  const revoke = useMutation({
    mutationFn: (inviteId: string) => api("revokeInvite", { params: { id: inviteId } }),
    onSuccess: () => toast.success("邀请已停用，链接不能再用了"),
    onError: (e) => toast.error(describeError(e, inviteErrors)),
    onSettled: () => {
      setRevoking(null);
      void queryClient.invalidateQueries({ queryKey: keys.invites });
    },
  });
  const list = invites.data?.invites ?? [];

  // Someone joined since this list was last read: the people above are listed again too.
  const joined = invites.data ? list.reduce((sum, invite) => sum + invite.joined.length, 0) : null;
  const lastJoined = useRef<number | null>(null);
  useEffect(() => {
    if (joined === null) return;
    if (lastJoined.current !== null && lastJoined.current !== joined) {
      void queryClient.invalidateQueries({ queryKey: keys.users });
    }
    lastJoined.current = joined;
  }, [joined, queryClient]);

  return (
    <section className="system invites" aria-labelledby={id}>
      <h2 id={id} className="eyebrow system-head">
        邀请
      </h2>
      {invites.isError ? (
        <ErrorNote
          message={describeError(invites.error, inviteErrors)}
          onRetry={() => void invites.refetch()}
        />
      ) : null}
      {invites.isPending ? <p className="system-list system-empty">加载中…</p> : null}
      {invites.data ? (
        <div className="system-list">
          {list.length === 0 ? (
            <p className="system-empty">
              还没有邀请。点上面的「邀请朋友」，把链接发给朋友，对方就能自己建账号。
            </p>
          ) : null}
          {list.map((invite) => (
            <InviteRow key={invite.id} invite={invite} onRevoke={() => setRevoking(invite)} />
          ))}
        </div>
      ) : null}
      {invites.data && list.length > 0 ? (
        <p className="system-hint admin-hint">过期或停用的邀请 30 天后自动从这里消失。</p>
      ) : null}
      <ConfirmDialog
        open={revoking !== null}
        title="停用这个邀请？"
        body={
          <>
            <span className="ellipsis dialog-subject">{revoking ? titleOf(revoking) : ""}</span>
            链接马上失效，还没加入的人就用不了了。
            {revoking && revoking.joined.length > 0
              ? `已经加入的 ${revoking.joined.length} 个人不受影响。`
              : ""}
          </>
        }
        confirmLabel="停用"
        busy={revoke.isPending}
        onConfirm={() => revoking && revoke.mutate(revoking.id)}
        onClose={() => setRevoking(null)}
      />
    </section>
  );
}
