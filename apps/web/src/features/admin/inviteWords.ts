import type { AdminInvite } from "@verbatim/contract";

const DAY = 86_400_000;

/** 「7 天内有效」 as of now; under a day is left as 「24 小时内有效」. */
export function validFor(expiresAt: string, now = Date.now()): string {
  const days = Math.ceil((new Date(expiresAt).getTime() - now) / DAY);
  return days <= 1 ? "24 小时内有效" : `${days} 天内有效`;
}

/**
 * What to paste into a chat. The link comes last and nothing follows it: chat apps take whatever
 * touches a link into it, and the invitation's code is its end.
 */
export function inviteWords(
  invite: Pick<AdminInvite, "url" | "expiresAt">,
  deeptutor: boolean,
  now = Date.now(),
): string {
  const what = deeptutor ? "我在用 DeepTutor 学习" : "我在用 Verbatim 把视频变成文字和笔记";
  const valid = validFor(invite.expiresAt, now);
  return `${what}，给你留了位置。点这个链接，填名字、邮箱、设个密码就能用（${valid}）：${invite.url}`;
}
