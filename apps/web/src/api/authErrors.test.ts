import { expect, test } from "bun:test";
import { describeReplaceError } from "./authErrors";

test("what the server says about a replacement it refuses is shown in its own words, and only a weak new password is the field's", () => {
  for (const error of [
    { status: 400, code: "PASSWORD_TOO_WEAK", message: "新密码太容易被猜到：里面有年份或生日" },
    { status: 429, code: "TOO_MANY_ATTEMPTS", message: "这个账号的登录已暂停，请 15 分钟后再试。" },
    { status: 400, code: "VALIDATION_ERROR", message: "这个密码不用更换，请直接登录。" },
  ]) {
    const told = describeReplaceError(error);
    expect({ code: error.code, back: told.back, newPassword: told.newPassword }).toEqual({
      code: error.code,
      back: false,
      newPassword: error.code === "PASSWORD_TOO_WEAK",
    });
    expect(told.message).toStartWith(error.message);
    // One full stop, whether or not the server put one.
    expect(told.message).toMatch(/[^。]。$/);
  }
});

test("a current password that no longer opens the account sends the person back to signing in", () => {
  const wrong = describeReplaceError({
    status: 401,
    code: "INVALID_EMAIL_OR_PASSWORD",
    message: "Invalid email or password",
  });
  expect(wrong).toMatchObject({ back: true, banned: false });
  const banned = describeReplaceError({ status: 403, code: "BANNED_USER", message: "Banned" });
  expect(banned).toMatchObject({ back: true, banned: true });
  // Better Auth's English is not what a person reads.
  for (const told of [wrong, banned]) expect(told.message).not.toMatch(/[A-Za-z]{4}/);
});

test("a failure with no words of ours still says something in Chinese, and keeps the form", () => {
  const offline = describeReplaceError({});
  const broken = describeReplaceError({ status: 500, message: "Internal Server Error" });
  const hurried = describeReplaceError({ status: 429, message: "Too many requests." });
  for (const told of [offline, broken, hurried]) {
    expect(told.back).toBe(false);
    expect(told.message).not.toMatch(/[A-Za-z]{4}/);
  }
  // Each is told apart: no network, held back for a moment, anything else.
  expect(new Set([offline.message, broken.message, hurried.message]).size).toBe(3);
});
