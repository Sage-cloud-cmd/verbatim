import { afterEach, beforeEach, expect, test } from "bun:test";
import type { VideoDetail } from "@verbatim/contract";
import {
  followNews,
  lastPane,
  type NotesNews,
  noNews,
  notesTabLabel,
  openingPane,
  type Pane,
  rememberPane,
} from "./pane";

const scope = globalThis as unknown as Record<string, unknown>;
let kept = new Map<string, string>();
beforeEach(() => {
  kept = new Map();
  scope.localStorage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
});
afterEach(() => {
  delete scope.localStorage;
});

test("the part read last opens first, and anything else kept in its place opens the transcript", () => {
  expect(lastPane()).toBe("transcript");
  rememberPane("notes");
  expect(lastPane()).toBe("notes");
  rememberPane("transcript");
  expect(lastPane()).toBe("transcript");

  for (const stored of ["", "note", "NOTES", "1"]) {
    kept.set("verbatim:detail-pane", stored);
    expect(lastPane()).toBe("transcript");
  }
});

test("a browser that will not keep anything opens the transcript and does not break", () => {
  const refusing = () => {
    throw new Error("storage is closed");
  };
  scope.localStorage = { getItem: refusing, setItem: refusing };
  expect(lastPane()).toBe("transcript");
  expect(() => rememberPane("notes")).not.toThrow();
});

test("a video opens on the notes only if that is where the person was, no moment was asked for, and the notes are not still waiting for a transcript", () => {
  expect(openingPane("notes", false, "ready")).toBe("notes");
  expect(openingPane("notes", false, "generating")).toBe("notes");
  expect(openingPane("notes", false, "failed")).toBe("notes");
  // Opened at a moment of the video: that is a place in the transcript.
  expect(openingPane("notes", true, "ready")).toBe("transcript");
  // Nothing on the notes side yet; the progress is on the transcript's.
  expect(openingPane("notes", false, "waiting")).toBe("transcript");
  expect(openingPane("transcript", false, "ready")).toBe("transcript");
});

/** The news after each of these states in turn, as the page follows the video's polls. */
function follow(steps: [VideoDetail["notes"]["state"], Pane][]) {
  let news: NotesNews = noNews;
  const labels: string[] = [];
  for (const [state, pane] of steps) {
    news = followNews(news, state, pane);
    labels.push(notesTabLabel(news, pane));
  }
  return labels;
}

test("the 笔记 switch says when notes are being written, and when they were written while the person was elsewhere, until they look", () => {
  expect(
    follow([
      ["waiting", "transcript"],
      ["queued", "transcript"],
      ["generating", "transcript"],
      ["ready", "transcript"],
      // Polled again with nothing new: still unseen.
      ["ready", "transcript"],
      ["ready", "notes"],
      ["ready", "transcript"],
    ]),
  ).toEqual([
    "笔记",
    "笔记 · 写作中",
    "笔记 · 写作中",
    "笔记 · 已写好",
    "笔记 · 已写好",
    "笔记",
    "笔记",
  ]);
});

test("a person who is on the notes while they are written is told nothing, and a failed job is not 'written'", () => {
  expect(
    follow([
      ["generating", "notes"],
      ["ready", "notes"],
      ["ready", "transcript"],
    ]),
  ).toEqual(["笔记", "笔记", "笔记"]);
  expect(
    follow([
      ["generating", "transcript"],
      ["failed", "transcript"],
    ]),
  ).toEqual(["笔记 · 写作中", "笔记"]);
});

test("notes that were there all along say nothing, and a video not yet known changes nothing", () => {
  expect(follow([["ready", "transcript"]])).toEqual(["笔记"]);
  const writing = followNews(noNews, "generating", "transcript");
  expect(followNews(writing, undefined, "transcript")).toBe(writing);
  // Nothing changed: the same object, so the page does not render again for it.
  expect(followNews(writing, "queued", "transcript")).toBe(writing);
});
