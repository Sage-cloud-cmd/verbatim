import { expect, test } from "bun:test";
import { hideLinkCode, readLinkCode } from "../uploadLink/code";
import { inviteCode } from "./code";

const INVITE = `${"Ab3_-".repeat(8)}xyz`; // 43 characters of base64url
const UPLOAD = "9".repeat(43);

/** A tab: its address, its history and its sessionStorage, shared by every page opened in it. */
function tab() {
  const kept = new Map<string, string>();
  const place = {
    location: { hash: "", pathname: "/", search: "" },
    history: {
      state: null,
      replaceState() {
        place.location.hash = "";
      },
    },
    sessionStorage: {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    },
  };
  return place;
}

test("a tab keeps an invitation's code and an upload link's apart", () => {
  const place = tab();
  place.location.hash = `#${UPLOAD}`;
  hideLinkCode(place);
  // The join page opened later in the same tab, without a link of its own.
  expect(inviteCode.read(place)).toBeNull();

  place.location.hash = `#${INVITE}`;
  expect(inviteCode.read(place)).toBe(INVITE);
  inviteCode.hide(place);
  expect([place.location.hash, inviteCode.read(place), readLinkCode(place)]).toEqual([
    "",
    INVITE,
    UPLOAD,
  ]);
});

test("once the account exists the tab forgets the invitation, and only the invitation", () => {
  const place = tab();
  place.location.hash = `#${UPLOAD}`;
  hideLinkCode(place);
  place.location.hash = `#${INVITE}`;
  inviteCode.hide(place);
  inviteCode.forget(place);
  expect([inviteCode.read(place), readLinkCode(place)]).toEqual([null, UPLOAD]);
});
