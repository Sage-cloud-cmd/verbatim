import { beforeEach, expect, test } from "bun:test";
import { user } from "./auth-schema";
import {
  claimInviteUse,
  countOpenInvites,
  findInvite,
  insertInvite,
  releaseInviteUse,
  revokeInvite,
} from "./invites";
import { type Db, openDatabase } from "./open";
import { updateUserRow } from "./users";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
let db: Db;

beforeEach(() => {
  db = openDatabase(":memory:");
  db.insert(user).values({ id: "admin", name: "站长", email: "a@x.test", role: "admin" }).run();
});

function invite(id: string, over: { maxUses?: number; uses?: number; expiresAt?: number } = {}) {
  insertInvite(db, {
    id,
    createdBy: "admin",
    codeHash: `hash-${id}`,
    codeCipher: `sealed-${id}`,
    note: null,
    maxUses: over.maxUses ?? 2,
    uses: over.uses ?? 0,
    createdAt: new Date(NOW - DAY),
    expiresAt: new Date(over.expiresAt ?? NOW + DAY),
    revokedAt: null,
  });
}

const uses = (id: string) => findInvite(db, id)?.invite.uses;

test("places are claimed one at a time until none is left; a place given back can be taken again", () => {
  invite("i");
  expect([claimInviteUse(db, "i", NOW), claimInviteUse(db, "i", NOW)]).toEqual([true, true]);
  expect([claimInviteUse(db, "i", NOW), uses("i")]).toEqual([false, 2]);
  releaseInviteUse(db, "i");
  expect([uses("i"), claimInviteUse(db, "i", NOW), claimInviteUse(db, "i", NOW)]).toEqual([
    1,
    true,
    false,
  ]);
});

test("no place is claimed once the invitation expired, was revoked, or its maker stopped being an enabled admin", () => {
  for (const id of ["expired", "revoked", "banned", "demoted", "restored"]) invite(id);
  db.$client.run("UPDATE invites SET expires_at = ? WHERE id = 'expired'", [NOW]);
  revokeInvite(db, "revoked", NOW - 1);
  const claimed = (id: string) => [claimInviteUse(db, id, NOW), uses(id)];
  expect([claimed("expired"), claimed("revoked")]).toEqual([
    [false, 0],
    [false, 0],
  ]);

  updateUserRow(db, "admin", { banned: true });
  expect([claimed("banned"), countOpenInvites(db, "admin", NOW)]).toEqual([[false, 0], 0]);
  updateUserRow(db, "admin", { banned: false, role: "member" });
  expect([claimed("demoted"), findInvite(db, "demoted")?.makerEnabled]).toEqual([
    [false, 0],
    false,
  ]);
  updateUserRow(db, "admin", { role: "admin" });
  expect([claimed("restored"), findInvite(db, "restored")?.makerEnabled]).toEqual([
    [true, 1],
    true,
  ]);
});

test("revoking again keeps the first time", () => {
  invite("i");
  expect([revokeInvite(db, "i", NOW), revokeInvite(db, "i", NOW + DAY)]).toEqual([true, true]);
  expect(findInvite(db, "i")?.invite.revokedAt?.getTime()).toBe(NOW);
  expect(revokeInvite(db, "missing", NOW)).toBe(false);
});
