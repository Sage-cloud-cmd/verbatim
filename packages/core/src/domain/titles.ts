/** One hashtag: `#` and letters, digits, `_`, `-` or `·`, not only digits (`#1` is a number). */
const TRAILING_TAG = /#(?![0-9]+$)[\p{L}\p{M}\p{N}_\-·]+$/u;
const GLUED_TO_WORD = /[A-Za-z0-9]$/;

/**
 * A title split into its own words and the run of hashtags at its end, as Bilibili and Douyin
 * titles carry them ("…当中#家庭教育 #育儿经验分享"). Only the trailing run counts. A `#` glued to a
 * Latin letter or digit is part of a word ("学习C#编程"), unless that letter ends another tag
 * ("#study#tips"). A title made only of tags is kept whole, so there is always text to show.
 */
export function splitHashtags(title: string): { text: string; tags: string[] } {
  const whole = title.trim();
  let rest = whole;
  const tags: string[] = [];
  for (let tag = TRAILING_TAG.exec(rest); tag; tag = TRAILING_TAG.exec(rest)) {
    const before = rest.slice(0, tag.index);
    if (GLUED_TO_WORD.test(before) && !TRAILING_TAG.test(before)) break;
    tags.unshift(tag[0]);
    rest = before.trimEnd();
  }
  return tags.length > 0 && rest !== "" ? { text: rest, tags } : { text: whole, tags: [] };
}

// ---------------------------------------------------------------- a series' parts

const SERIES_TAG_MAX = 30;
const PART_TITLE_MAX = 200;

/**
 * The category a series' parts go into (a Bilibili video's 分 P, a course's lessons): its title
 * without its own trailing hashtags or a leading 【…】, cut at the first comma, bar, colon or
 * bracket, as one hashtag `splitHashtags` recognises (letters, digits, `_`, `-`, `·`, not only
 * digits), at most 30 characters. Null when nothing usable is left.
 */
export function seriesTag(title: string): string | null {
  let name = splitHashtags(title.replace(/\s+/g, " ")).text.trim();
  while (/^【[^】]*】/.test(name)) name = name.replace(/^【[^】]*】\s*/, "");
  const cut = name.split(/[，,|｜:：（(]/)[0] ?? "";
  for (const candidate of [cut, name]) {
    const tag = Array.from(candidate.replace(/[^\p{L}\p{M}\p{N}_\-·]/gu, ""))
      .slice(0, SERIES_TAG_MAX)
      .join("");
    if (tag !== "" && !/^[0-9]+$/.test(tag)) return tag;
  }
  return null;
}

/**
 * What one part of a series is called in the library: the part's own name and the series' tag
 * (`第一节：Agent 通识课 #Codex做AI漫剧`), so all its parts share a category however each one came
 * in. Without a usable tag, `系列标题 · 分 P 名`; without a part name, the series title. At most
 * 200 UTF-16 units, as the contract's `Title`, the tag kept whole.
 */
export function partTitle(seriesTitle: string, partName: string): string {
  const series = seriesTitle.replace(/\s+/g, " ").trim();
  const part = partName.replace(/\s+/g, " ").trim();
  if (part === "") return clip(series, PART_TITLE_MAX);
  const tag = seriesTag(series);
  if (tag === null) return clip(series === "" ? part : `${series} · ${part}`, PART_TITLE_MAX);
  const suffix = ` #${tag}`;
  return `${clip(part, PART_TITLE_MAX - suffix.length)}${suffix}`;
}

/** At most `max` UTF-16 units (the contract's `Title` counts those), never splitting a character. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = "";
  for (const char of text) {
    if (out.length + char.length > max - 1) break;
    out += char;
  }
  return `${out}…`;
}

/**
 * What a series is called at a glance: its source title without trailing hashtags or a leading
 * 【…】, cut before the first ：:！!？?（(｜| or 「——」, as people name a course to themselves
 * (「AI agent + Codex：自动化生成视频全流程实战分享！…」 → 「AI agent + Codex」). When the cut leaves
 * fewer than 4 characters, the cleaned title as it is. The person can rename it.
 */
export function seriesShortName(title: string): string {
  let name = splitHashtags(title.replace(/\s+/g, " ")).text.trim();
  while (/^【[^】]*】/.test(name)) name = name.replace(/^【[^】]*】\s*/, "");
  const cut = (name.split(/[：:！!？?（(｜|]|——/)[0] ?? "").trim();
  const chosen = Array.from(cut).length >= 4 ? cut : name;
  return clip(chosen || title.trim(), PART_TITLE_MAX);
}
