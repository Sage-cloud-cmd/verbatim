import type { Role } from "@verbatim/contract";
import { DomainError } from "../ports/library";

export type AccountChange =
  | { kind: "update"; role?: Role | undefined; disabled?: boolean | undefined }
  | { kind: "delete" };

/**
 * Guards admin actions so the site never locks itself out: nobody disables or deletes their own
 * account, and at least one enabled admin always remains.
 */
export function assertAccountChangeAllowed(input: {
  actorId: string;
  target: { id: string; role: Role; disabled: boolean };
  change: AccountChange;
  /** Enabled admins right now, the target included if it is one. */
  enabledAdmins: number;
}): void {
  const { actorId, target, change } = input;
  const self = actorId === target.id;
  if (change.kind === "delete" && self) throw new DomainError("conflict", "不能删除自己的账号");
  if (change.kind === "update" && change.disabled === true && self) {
    throw new DomainError("conflict", "不能停用自己的账号");
  }
  const countsNow = target.role === "admin" && !target.disabled;
  const countsAfter =
    change.kind === "update" &&
    (change.role ?? target.role) === "admin" &&
    !(change.disabled ?? target.disabled);
  if (countsNow && !countsAfter && input.enabledAdmins <= 1) {
    throw new DomainError("conflict", "至少要保留一个可用的管理员");
  }
}
