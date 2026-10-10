import { expect, test } from "bun:test";
import { passwordWeakness } from "./passwords";

const refused = (password: string, owner = {}) => passwordWeakness(password, owner) !== null;

test("long-looking passwords built from predictable parts are refused", () => {
  // One case per kind of part, each long enough to pass a plain length check.
  expect(refused("12345678.Abc")).toBe(true);
  expect(refused("987654321a")).toBe(true);
  expect(refused("xyzabcdefg!1")).toBe(true);
  expect(refused("aaaaaaaaaa")).toBe(true);
  expect(refused("Kw7.Kw7.Kw7.")).toBe(true);
  expect(refused("1qaz2wsx3edc")).toBe(true);
  expect(refused("147258369a")).toBe(true);
  expect(refused("woaini1314520")).toBe(true);
  expect(refused("Passw0rd!2024")).toBe(true);
  expect(refused("wang19990101")).toBe(true);
});

test("random passwords and unrelated words strung together are accepted", () => {
  expect(refused("x7m2kq9wpd4rtn")).toBe(false);
  expect(refused("correct-horse-1-battery")).toBe(false);
  expect(refused("student-party-power")).toBe(false);
  expect(refused("我的密码是一二三四五六")).toBe(false);
  // Digits that merely look like a year at either end of a longer number are not a date.
  expect(refused("2019645837")).toBe(false);
  expect(refused("8372641999")).toBe(false);
});

test("a predictable part counts as one character and eight are needed", () => {
  expect(refused("12345678kp7wq9")).toBe(true);
  expect(refused("12345678kp7wq9x")).toBe(false);
});

test("a password built on its owner's email, name or this site is refused for them", () => {
  const owner = { email: "kestrel90412@example.test", name: "Marlowe" };
  // Either half of the address on its own, the name, the site.
  for (const password of ["90412kestrel", "Marlowe#x7k2q", "verbatim-x7k2q"]) {
    expect({ password, refused: refused(password, owner) }).toEqual({ password, refused: true });
  }
  expect(refused("li.na88-x7kq", { email: "li.na88@example.test" })).toBe(true);
  // The same passwords are fine for somebody else.
  expect(refused("90412kestrel")).toBe(false);
  expect(refused("Marlowe#x7k2q")).toBe(false);
  expect(refused("li.na88-x7kq")).toBe(false);
});
