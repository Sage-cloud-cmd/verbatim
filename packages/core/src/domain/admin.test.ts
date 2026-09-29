import { expect, test } from "bun:test";
import { type AccountChange, assertAccountChangeAllowed } from "./admin";

const admin = { id: "a", role: "admin" as const, disabled: false };
const member = { id: "m", role: "member" as const, disabled: false };

function attempt(
  actorId: string,
  target: typeof admin | typeof member,
  change: AccountChange,
  enabledAdmins: number,
) {
  try {
    assertAccountChangeAllowed({ actorId, target, change, enabledAdmins });
    return "ok";
  } catch (error) {
    return (error as { code: string }).code;
  }
}

test("admins cannot disable or delete themselves", () => {
  expect(attempt("a", admin, { kind: "update", disabled: true }, 2)).toBe("conflict");
  expect(attempt("a", admin, { kind: "delete" }, 2)).toBe("conflict");
});

test("the last enabled admin cannot be demoted, disabled or deleted; others can", () => {
  expect(attempt("b", admin, { kind: "update", role: "member" }, 1)).toBe("conflict");
  expect(attempt("b", admin, { kind: "update", disabled: true }, 1)).toBe("conflict");
  expect(attempt("b", admin, { kind: "delete" }, 1)).toBe("conflict");
  expect(attempt("a", admin, { kind: "update", role: "member" }, 2)).toBe("ok");
  expect(attempt("a", member, { kind: "update", disabled: true }, 1)).toBe("ok");
  expect(attempt("a", member, { kind: "update", role: "admin" }, 1)).toBe("ok");
});
