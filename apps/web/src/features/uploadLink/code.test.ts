import { expect, test } from "bun:test";
import { codeFromHash, hideLinkCode, openedWithoutLink, readLinkCode } from "./code";

const CODE = `${"Ab3_-".repeat(8)}xyz`; // 43 characters of base64url
const OTHER = "9".repeat(43);

/** A tab: its address, its history (recording replaceState) and its sessionStorage. */
function tab(hash: string, { storageBroken = false } = {}) {
  const kept = new Map<string, string>();
  const replaced: string[] = [];
  const place = {
    location: { hash, pathname: "/u", search: "" },
    history: {
      state: { key: "router-state" },
      replaceState(state: unknown, _title: string, url: string) {
        expect(state).toEqual({ key: "router-state" }); // the router's state is passed through
        replaced.push(url);
        place.location.hash = "";
      },
    },
    sessionStorage: {
      getItem(key: string) {
        if (storageBroken) throw new Error("denied");
        return kept.get(key) ?? null;
      },
      setItem(key: string, value: string) {
        if (storageBroken) throw new Error("denied");
        kept.set(key, value);
      },
      removeItem(key: string) {
        if (storageBroken) throw new Error("denied");
        kept.delete(key);
      },
    },
  };
  return { place, replaced, kept };
}

test("the code is the fragment: exactly 43 base64url characters", () => {
  expect(codeFromHash(`#${CODE}`)).toBe(CODE);
  expect(codeFromHash(CODE)).toBe(CODE);
  expect(codeFromHash("")).toBeNull();
  expect(codeFromHash("#")).toBeNull();
  expect(codeFromHash(`#${CODE.slice(0, 42)}`)).toBeNull(); // copied one character short
  expect(codeFromHash(`#${CODE}A`)).toBeNull(); // a longer run is another string, not this code
  expect(codeFromHash(`#${CODE.slice(0, 20)}/${CODE.slice(21)}`)).toBeNull();
});

test("punctuation a chat app dragged into the link is not part of the code", () => {
  expect(codeFromHash(`#${CODE}%E3%80%82`)).toBe(CODE); // 。
  expect(codeFromHash(`#${CODE}。`)).toBe(CODE);
  expect(codeFromHash(`#${CODE})`)).toBe(CODE);
  expect(codeFromHash(`#${CODE}?from=chat`)).toBe(CODE);
});

test("the code leaves the address bar and survives a reload of the tab", () => {
  const { place, replaced } = tab(`#${CODE}`);
  expect(readLinkCode(place)).toBe(CODE);
  hideLinkCode(place);
  expect(replaced).toEqual(["/u"]);
  expect(place.location.hash).toBe("");
  // Reloaded (or rendered twice): no fragment any more, the tab still knows its code.
  expect(readLinkCode(place)).toBe(CODE);
  hideLinkCode(place);
  expect(replaced).toEqual(["/u"]);
});

test("a new fragment replaces the kept code, also when it is broken", () => {
  const { place } = tab(`#${CODE}`);
  hideLinkCode(place);

  place.location.hash = `#${OTHER}`;
  expect(readLinkCode(place)).toBe(OTHER);
  hideLinkCode(place);
  expect(readLinkCode(place)).toBe(OTHER);

  place.location.hash = "#copied-only-half";
  expect(readLinkCode(place)).toBeNull();
  hideLinkCode(place);
  expect(place.location.hash).toBe(""); // a broken code is hidden all the same
  expect(readLinkCode(place)).toBeNull();
});

test("without storage the code still works and still leaves the address bar", () => {
  const { place, replaced } = tab(`#${CODE}`, { storageBroken: true });
  expect(readLinkCode(place)).toBe(CODE);
  hideLinkCode(place);
  expect(replaced).toEqual(["/u"]);
  expect(readLinkCode(place)).toBeNull();
});

test("a tab opened without any link has no code", () => {
  const { place, replaced } = tab("");
  expect(readLinkCode(place)).toBeNull();
  hideLinkCode(place);
  expect(replaced).toEqual([]);
});

test("a tab opened with nothing after /u is told apart from a damaged link and from a kept code", () => {
  expect(openedWithoutLink(tab("").place)).toBe(true);
  expect(openedWithoutLink(tab("#").place)).toBe(true);
  // Copied only in part: a link did come along, and it is the link that is wrong.
  expect(openedWithoutLink(tab("#copied-only-half").place)).toBe(false);
  expect(openedWithoutLink(tab(`#${CODE}`).place)).toBe(false);
  // Reloaded after the code left the address bar: bare to look at, but the tab has its code.
  const { place } = tab(`#${CODE}`);
  hideLinkCode(place);
  expect(openedWithoutLink(place)).toBe(false);
});
