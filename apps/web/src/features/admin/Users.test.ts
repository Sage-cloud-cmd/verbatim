import { afterAll, afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { AdminUser } from "@verbatim/contract";
import { createElement, type FunctionComponent } from "react";
import { openFormPage } from "../../testing/formPage";
import { untyped } from "../../testing/page";

const page = await openFormPage((ms) => jest.advanceTimersByTime(ms));
beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(async () => {
  await page.finish();
  jest.useRealTimers();
});
afterAll(page.close);
const { UsersAdmin } = (await import(untyped("./Users.tsx"))) as { UsersAdmin: FunctionComponent };

const person = (id: string, name: string, role: AdminUser["role"]): AdminUser => ({
  id,
  email: `${id}@example.com`,
  name,
  role,
  disabled: false,
  createdAt: "2026-10-01T00:00:00.000Z",
});
const me = person("owner", "阿东", "admin");
const friend = person("lyyh", "小陈", "member");

/** The admin page, signed in as `me`; unless told otherwise `friend` is the only other person. */
async function openAdmin(users: AdminUser[] = [me, friend]) {
  page.api.answer("GET /api/me", {
    json: { id: me.id, email: me.email, name: me.name, role: "admin" },
  });
  page.api.answer("GET /api/admin/users", { json: { users } });
  const view = await page.show(createElement(UsersAdmin));
  const all = (selector: string, within: Element = view.container) => [
    ...within.querySelectorAll<HTMLElement>(selector),
  ];
  const row = (who: AdminUser) => {
    const found = all(".user").find((el) => el.textContent?.includes(who.email));
    if (!found) throw new Error(`no row for ${who.email}`);
    return found;
  };
  const sheet = () => {
    const open = view.container.querySelector<HTMLElement>("dialog.sheet[open]");
    if (!open) throw new Error("no sheet is open");
    return open;
  };
  const button = (label: string, within: Element) => {
    const found = all("button", within).find((b) => b.textContent?.includes(label));
    if (!found) throw new Error(`no button says 「${label}」`);
    return found as HTMLButtonElement;
  };
  return {
    ...view,
    sheet,
    sheetOpen: () => view.container.querySelector("dialog.sheet[open]") !== null,
    /** An entry of a person's ⋯ menu. */
    menuItem: (who: AdminUser, label: string) => button(label, row(who)),
    choose: (who: AdminUser, label: string) => page.fire(button(label, row(who)), "click"),
    press: (label: string, within: Element = sheet()) => page.fire(button(label, within), "click"),
    submit: () => page.fire(sheet().querySelector("form") as Element, "submit"),
    /** The × in the sheet's corner. */
    close: () => page.fire(sheet().querySelector(".sheet-close") as Element, "click"),
    /** What the sheet's "send this to them" box holds. */
    message: () => {
      const box = sheet().querySelector("textarea");
      return box ? box.value || box.defaultValue : null;
    },
    /** The question a guarded sheet asks before it closes; null while nothing is asked. */
    asked: () =>
      all("dialog.dialog[open]")
        .map((d) => d.textContent ?? "")
        .join("") || null,
    answer: (label: string) => {
      const [question] = all("dialog.dialog[open]");
      if (!question) throw new Error("nothing is being asked");
      return page.fire(button(label, question), "click");
    },
  };
}

test("a reset password stays on screen, with a way to copy it, until the admin has it", async () => {
  const admin = await openAdmin();
  page.api.answer(`POST /api/admin/users/${friend.id}/password`, { status: 204 });
  await admin.choose(friend, "重设密码");
  await admin.press("随机生成");
  const password = admin.sheet().querySelector("input")?.value ?? "";
  expect(password).toHaveLength(14);

  await admin.submit();
  // The sheet did not close: the message to send holds who it is for and the new password.
  expect(admin.sheetOpen()).toBe(true);
  expect(admin.message()).toContain(friend.email);
  expect(admin.message()).toContain(password);
  expect(admin.sheet().textContent).toContain("只在这里显示这一次");

  // Not copied yet: the close button asks instead of throwing the password away.
  await admin.close();
  expect(admin.asked()).toContain("新密码只显示这一次");
  await admin.answer("取消");
  expect(admin.message()).toContain(password);

  await admin.press("复制");
  expect(page.clipboard.texts.at(-1)).toContain(password);
  await admin.close();
  expect(admin.asked()).toBeNull();
  expect(admin.sheetOpen()).toBe(false);
});

test("a new-user form asks before closing once something is typed, not while it is empty", async () => {
  const admin = await openAdmin();
  await admin.press("新建用户", admin.container);
  await admin.close();
  expect(admin.asked()).toBeNull();
  expect(admin.sheetOpen()).toBe(false);

  await admin.press("新建用户", admin.container);
  await page.type(admin.sheet().querySelector("input") as Element, "friend@example.com");
  await admin.close();
  expect(admin.asked()).toContain("刚填的内容还没有保存");
  expect(admin.sheetOpen()).toBe(true);
});

test("a new user's initial password is not thrown away without asking", async () => {
  const admin = await openAdmin();
  const created = person("friend", "小周", "member");
  page.api.answer("POST /api/admin/users", { json: created });
  await admin.press("新建用户", admin.container);
  const [email, name] = admin.sheet().querySelectorAll("input");
  await page.type(email as Element, created.email);
  await page.type(name as Element, created.name);
  await admin.press("随机生成");
  const password = admin.sheet().querySelectorAll("input")[2]?.value ?? "";
  await admin.submit();
  expect(admin.message()).toContain(password);

  await admin.close();
  expect(admin.asked()).toContain("初始密码只显示这一次");
  await admin.answer("取消");
  await admin.press("复制");
  await admin.close();
  expect(admin.asked()).toBeNull();
  expect(admin.sheetOpen()).toBe(false);
});

test("a reset answered after its sheet was cancelled says so and leaves the open sheet alone", async () => {
  const admin = await openAdmin();
  const answer = page.api.hold(`POST /api/admin/users/${friend.id}/password`);
  await admin.choose(friend, "重设密码");
  await admin.press("随机生成");
  await admin.submit();
  // Still on its way: 取消 is there to press, and closes the sheet.
  await admin.press("取消");
  expect(admin.sheetOpen()).toBe(false);

  await admin.press("新建用户", admin.container);
  const typed = admin.sheet().querySelector("input") as HTMLInputElement;
  await page.type(typed, "someone@example.com");
  await answer({ status: 204 });
  // The sheet opened since is neither closed nor turned into the other form's result.
  expect(admin.sheet().querySelector("input")).toBe(typed);
  expect(typed.value).toBe("someone@example.com");
  expect(admin.message()).toBeNull();
  // The password did change and nobody saw it.
  expect(page.toasts().join()).toContain(`${friend.email} 的密码已经重设`);
  expect(page.toasts().join()).toContain("请再重设一次");
});

test("a reset that fails after its sheet was cancelled changes nothing and says nothing", async () => {
  const admin = await openAdmin();
  const answer = page.api.hold(`POST /api/admin/users/${friend.id}/password`);
  await admin.choose(friend, "重设密码");
  await admin.press("随机生成");
  await admin.submit();
  await admin.press("取消");
  await answer({ status: 404, json: { error: { code: "not_found", message: "用户不存在" } } });
  expect(admin.sheetOpen()).toBe(false);
  expect(page.toasts()).toEqual([]);
});

test("a user created after the sheet was cancelled is reported, with what to do about the password", async () => {
  const admin = await openAdmin();
  const created = person("late", "小吴", "member");
  const answer = page.api.hold("POST /api/admin/users");
  await admin.press("新建用户", admin.container);
  const [email, name] = admin.sheet().querySelectorAll("input");
  await page.type(email as Element, created.email);
  await page.type(name as Element, created.name);
  await admin.press("随机生成");
  await admin.submit();
  await admin.press("取消");
  expect(admin.sheetOpen()).toBe(false);

  await answer({ json: created });
  expect(admin.sheetOpen()).toBe(false);
  expect(page.toasts().join()).toContain(`已创建 ${created.email}`);
  expect(page.toasts().join()).toContain("重设密码");
});

const UPDATE = `PATCH /api/admin/users/${friend.id}`;
const updates = () => page.api.calls.filter((call) => call.route === UPDATE).map((c) => c.body);

test("停用 asks first, and only 停用 in the question signs the person out", async () => {
  const admin = await openAdmin();
  page.api.answer(UPDATE, { json: { ...friend, disabled: true } });
  await admin.choose(friend, "停用");
  expect(admin.asked()).toContain("停用这个用户");
  expect(admin.asked()).toContain(friend.email);
  expect(admin.asked()).toContain("退出登录");
  await admin.answer("取消");
  expect(admin.asked()).toBeNull();
  expect(updates()).toEqual([]);

  await admin.choose(friend, "停用");
  await admin.answer("停用");
  expect(updates()).toEqual([{ disabled: true }]);
  expect(admin.asked()).toBeNull();
  expect(admin.menuItem(friend, "启用").disabled).toBe(false);
});

test("启用 takes effect at once: it takes nothing from anyone", async () => {
  const admin = await openAdmin([me, { ...friend, disabled: true }]);
  page.api.answer(UPDATE, { json: friend });
  await admin.choose(friend, "启用");
  expect(admin.asked()).toBeNull();
  expect(updates()).toEqual([{ disabled: false }]);
});

test("an admin cannot give up their own admin role from the list", async () => {
  const admin = await openAdmin([me, { ...friend, role: "admin" }]);
  const own = admin.menuItem(me, "改为成员");
  // The page would stay up and every action on it fail.
  expect(own.disabled).toBe(true);
  expect(own.textContent).toContain("不能把自己改为成员");
  expect(admin.menuItem(friend, "改为成员").disabled).toBe(false);
});

test("after a role change the page asks again who is signed in", async () => {
  const admin = await openAdmin();
  page.api.answer(UPDATE, { json: { ...friend, role: "admin" } });
  const asked = () => page.api.calls.filter((call) => call.route === "GET /api/me").length;
  const before = asked();
  await admin.choose(friend, "设为管理员");
  expect(updates()).toEqual([{ role: "admin" }]);
  expect(asked()).toBe(before + 1);
});

test("an admin cannot reset their own password from the list", async () => {
  const admin = await openAdmin();
  const own = admin.menuItem(me, "重设密码");
  // It would sign them out with a password nobody kept.
  expect(own.disabled).toBe(true);
  expect(own.textContent).toContain("改自己的密码请到 设置 → 账号");
  expect(admin.menuItem(friend, "重设密码").disabled).toBe(false);
});
