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
