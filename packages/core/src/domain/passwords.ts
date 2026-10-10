/** Whose password it is: their own email and name are the first things a guesser tries. */
export type PasswordOwner = { email?: string | undefined; name?: string | undefined };

type Kind = "personal" | "common" | "sequence" | "repeat" | "keyboard" | "date";
type Part = { start: number; end: number; kind: Kind };

/** What a password must still be worth once every predictable part counts as one character. */
const MIN_SUBSTANCE = 8;

const reasons: Record<Kind, string> = {
  personal: "里面有你的邮箱、名字或本站的名字",
  common: "里面有太常见的密码用词（像 password、woaini、5201314）",
  sequence: "里面有一长串连着的数字或字母（像 12345、abcd）",
  repeat: "里面有重复的字符或片段（像 aaaa、abcabc）",
  keyboard: "里面有键盘上挨着的一串键（像 qwerty、1qaz2wsx）",
  date: "里面有年份或生日",
};

const SITE_NAMES = ["verbatim", "deeptutor"];

/** Stems of the passwords that lead leaked-password lists, Chinese ones included. */
const COMMON = [
  ...["password", "passw0rd", "p@ssword", "p@ssw0rd", "iloveyou", "loveyou", "love", "hello"],
  ...["admin", "root", "guest", "test", "login", "welcome", "letmein", "master", "monkey"],
  ...["dragon", "princess", "sunshine", "football", "superman"],
  ...["woaini", "aini", "wodemima", "mima", "caonima", "baobei", "laopo", "laogong", "nihao"],
  ...["woshi", "5201314", "1314520", "520", "521", "1314", "7758", "110120", "110119"],
  ...["abc", "qwe", "asd", "zxc", "qaz", "wsx", "1q2w3e", "q1w2e3", "a1b2c3", "1a2b3c", "zaq1"],
];

/** Key rows, the slanted columns under each digit, and the number pad's lines. */
const KEY_ROWS = [
  ...["1234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm"],
  ...["1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik9ol0p", "qazwsxedcrfvtgbyhnujmikolp"],
  ...["147258369", "789456123", "123698745", "159357", "1357924680", "2468013579"],
].flatMap((row) => [row, [...row].reverse().join("")]);

const MIN_RUN = 3;
// Three neighbouring keys turn up inside ordinary words ("party", "point"); four rarely do.
const MIN_KEY_RUN = 4;
const MIN_REPEAT = 3;

/** A year standing on its own, alone or as the start of a full date: 2003, 19990101. */
const DATE = /(?<!\d)(?:19|20)\d{2}(?:(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))?(?!\d)/g;

/** 1 for a digit, 2 for a letter, 0 for anything else. */
function classOf(code: number): number {
  if (code >= 48 && code <= 57) return 1;
  return code >= 97 && code <= 122 ? 2 : 0;
}

function personalWords(owner: PasswordOwner): string[] {
  const local = (owner.email ?? "").split("@")[0]?.toLowerCase() ?? "";
  const name = (owner.name ?? "").trim().toLowerCase();
  const words = [
    ...SITE_NAMES,
    local,
    ...name.split(/\s+/),
    // The number in "song3100880856", the name in "zhang.san": people reuse either half alone.
    ...(local.match(/\d{5,}|[a-z]{4,}/g) ?? []),
  ];
  return [...new Set(words.filter((word) => word.length >= 3))];
}

function occurrences(s: string, word: string, kind: Kind, parts: Part[]): void {
  for (let at = s.indexOf(word); at !== -1; at = s.indexOf(word, at + 1)) {
    parts.push({ start: at, end: at + word.length, kind });
  }
}

/** Digits or letters that step by one each time, up or down: "4567", "dcba". */
function runs(s: string, parts: Part[]): void {
  for (const step of [1, -1]) {
    let start = 0;
    for (let i = 1; i <= s.length; i++) {
      const kind = classOf(s.charCodeAt(i - 1));
      const continues =
        i < s.length &&
        kind !== 0 &&
        classOf(s.charCodeAt(i)) === kind &&
        s.charCodeAt(i) - s.charCodeAt(i - 1) === step;
      if (continues) continue;
      if (i - start >= MIN_RUN) parts.push({ start, end: i, kind: "sequence" });
      start = i;
    }
  }
}

function keyboardRuns(s: string, parts: Part[]): void {
  for (let start = 0; start < s.length; ) {
    let length = s.length - start;
    while (
      length >= MIN_KEY_RUN &&
      !KEY_ROWS.some((row) => row.includes(s.slice(start, start + length)))
    ) {
      length--;
    }
    if (length < MIN_KEY_RUN) {
      start++;
      continue;
    }
    parts.push({ start, end: start + length, kind: "keyboard" });
    start += length;
  }
}

/** Text that already appeared earlier in the password, overlaps included: "abab…", "Abc.Abc.". */
function echoes(s: string, parts: Part[]): void {
  for (let start = 1; start < s.length; ) {
    let length = s.length - start;
    while (length >= MIN_REPEAT && s.indexOf(s.slice(start, start + length)) >= start) length--;
    if (length < MIN_REPEAT) {
      start++;
      continue;
    }
    parts.push({ start, end: start + length, kind: "repeat" });
    start += length;
  }
}

/**
 * Why a new password is too easy to guess, as the rest of a sentence starting with "密码" or
 * "新密码", or null when it is fine. Length limits are the contract's `Password`.
 *
 * People's passwords are rarely as long as they look: "12345678.Abc" is one familiar run and
 * four characters. So every part a guesser tries first (runs, repeats, keyboard lines, the most
 * common passwords, dates, the owner's own email and name) counts as a single character, and
 * what is left has to be worth at least eight.
 */
export function passwordWeakness(password: string, owner: PasswordOwner = {}): string | null {
  const s = password.toLowerCase();
  const parts: Part[] = [];
  for (const word of personalWords(owner)) occurrences(s, word, "personal", parts);
  for (const word of COMMON) occurrences(s, word, "common", parts);
  runs(s, parts);
  keyboardRuns(s, parts);
  echoes(s, parts);
  for (const match of s.matchAll(DATE)) {
    parts.push({ start: match.index, end: match.index + match[0].length, kind: "date" });
  }

  // Longest first, and none overlapping, so no character is discounted twice.
  parts.sort((a, b) => b.end - b.start - (a.end - a.start));
  const taken = new Array<boolean>(s.length).fill(false);
  const chosen: Part[] = [];
  for (const part of parts) {
    if (taken.slice(part.start, part.end).includes(true)) continue;
    taken.fill(true, part.start, part.end);
    chosen.push(part);
  }
  const substance = chosen.length + taken.filter((used) => !used).length;
  if (substance >= MIN_SUBSTANCE) return null;
  const worst = chosen[0];
  return worst ? `太容易被猜到：${reasons[worst.kind]}` : "太短";
}
