/**
 * 翻译的**纯数据层**：目标语言、批次计划、可见性判定。
 *
 * 抽出来的理由与 grouping.ts 相同——这些规则决定「会不会多花一次模型调用」
 * 和「用户切语言时会不会看到串了的译文」，值得被单测直接钉住，
 * 而不是只能靠在浏览器里翻完 500 句来验证。
 */

export interface LanguageOption {
  code: string;
  label: string;
  /** 按钮上直接印的短标，不用悬停看 title 也知道点下去会翻成什么。 */
  badge: string;
}

/** 与老实现的 LANGS（static/detail.js:25，已删除）逐条一致，顺序也一致。 */
export const TRANSLATE_LANGS: readonly LanguageOption[] = [
  { code: "zh", label: "简体中文", badge: "中" },
  { code: "zh-Hant", label: "繁體中文", badge: "繁" },
  { code: "en", label: "English", badge: "EN" },
  { code: "ja", label: "日本語", badge: "日" },
  { code: "ko", label: "한국어", badge: "한" },
];

export const DEFAULT_TRANSLATE_LANG = "zh";

/**
 * 「翻译成」的目标语言和转录本身是同一种吗？
 *
 * 实测（审计 V）：一条中文转录、目标语言默认 zh，点「翻译」会真的发一次
 * `POST /api/tasks/{id}/translate`，2.5 秒后回一句
 * 「转录本身就是简体中文 / 没有调用翻译模型，也没有产生费用」。
 * 也就是说：**唯一的默认状态下，那颗按钮是一颗空操作按钮**——
 * 用户按下去、等了两秒半、被告知什么也没发生。
 *
 * 判定要宽一点：服务端存的语言码可能是 `zh`、`zh-CN`、`zh-Hans`、`ZH`，
 * 目标语言里有 `zh` 和 `zh-Hant`。规则是「主语言相同，且不是简繁之别」。
 * 简繁之间是**真的要翻**的，不能算作同一种。
 */
export function sameLanguage(
  transcriptLang: string | null | undefined,
  targetLang: string | null | undefined,
): boolean {
  const from = String(transcriptLang ?? "").trim().toLowerCase();
  const to = String(targetLang ?? "").trim().toLowerCase();
  if (!from || !to) return false;
  if (from === to) return true;
  const primary = (code: string) => code.split(/[-_]/)[0] ?? code;
  if (primary(from) !== primary(to)) return false;
  // 中文要看字形：zh-Hant 与 zh-Hans / zh-CN 之间是要翻的。
  if (primary(from) === "zh") {
    const script = (code: string) => (/hant|tw|hk|mo/.test(code) ? "hant" : "hans");
    return script(from) === script(to);
  }
  return true;
}

export function languageLabel(code: string): string {
  return TRANSLATE_LANGS.find((item) => item.code === code)?.label ?? code;
}

export function languageBadge(code: string): string {
  const known = TRANSLATE_LANGS.find((item) => item.code === code);
  if (known) return known.badge;
  // 自定义语言：取前两个字符。中文取两字（「粤语」），拉丁字母转大写（「FR」）。
  const text = String(code || "").trim();
  const head = [...text].slice(0, 2).join("");
  return /^[a-z]+$/i.test(head) ? head.toUpperCase() : head;
}

/**
 * 自定义语言的清洗。
 *
 * 老实现用 `window.prompt`（审计 C 节，移动端体验极差且无法样式化），新版换成
 * 行内输入框，但**清洗规则必须与服务端一致**：服务端
 * `normalize_target_lang`（services/content.py:1023）把自由文本压成单行并截到
 * 24 字后直接写进 system prompt。这里先做同样的事，让用户在按下确认之前就
 * 看到真正会被发出去的那个词，而不是发出去之后才发现被截断了。
 *
 * 返回 null 表示这不是一个可用的语言名。
 */
export function normalizeCustomLanguage(value: string): string | null {
  const collapsed = value.split(/\s+/).filter(Boolean).join(" ").trim();
  if (!collapsed) return null;
  return collapsed.slice(0, 24);
}

/** 服务端 TranslateInput 的上限是 50；前端固定 16，与老实现一致。 */
export const TRANSLATE_BATCH_SIZE = 16;

export interface TranslationStep {
  start: number;
  count: number;
  /**
   * 这一批已经有完整缓存，可以直接跳过、不调模型。
   * 老实现的同名优化（detail.js:1758）——**必须保留**：中断后重来时，
   * 已经翻好的部分不该再花一次钱。
   */
  cached: boolean;
}

/**
 * 一轮翻译要发哪些批次。
 *
 * `reusable` 表示任务里存的那份译文属于**同一个目标语言**。这一位是关键：
 * 缓存只属于它自己那个语言，绝不能让英文译文满足「日语已翻过」的判断
 * （老实现在 detail.js:1752 用 `cacheMatchesLanguage` 表达同一件事）。
 */
export function planTranslation(
  total: number,
  translations: readonly string[],
  reusable: boolean,
  batch: number = TRANSLATE_BATCH_SIZE,
): TranslationStep[] {
  const steps: TranslationStep[] = [];
  if (total <= 0 || batch <= 0) return steps;
  for (let start = 0; start < total; start += batch) {
    const count = Math.min(batch, total - start);
    let cached = false;
    if (reusable) {
      cached = true;
      for (let i = start; i < start + count; i++) {
        if (!String(translations[i] ?? "").trim()) {
          cached = false;
          break;
        }
      }
    }
    steps.push({ start, count, cached });
  }
  return steps;
}

/**
 * 译文该不该显示。
 *
 * 两个条件缺一不可：服务端存的偏好是「显示」，**并且**存的那份译文正是当前
 * 选定的语言。少了第二条，用户把目标语言从英文切到日语之后，屏幕上仍然挂着
 * 一整篇英文译文却标着「日本語」——老实现在切语言时专门处理过这一条
 * （detail.js:1972），新版把它做成一个函数，免得三处渲染各判一次。
 */
export function translationVisible(
  storedVisible: boolean,
  storedLang: string | null,
  selectedLang: string,
): boolean {
  return Boolean(storedVisible) && storedLang === selectedLang;
}

/** 这份任务里有没有可展示的译文（用于决定「显示/隐藏译文」按钮出不出现）。 */
export function hasTranslations(
  translations: readonly string[] | null | undefined,
  storedLang: string | null,
  selectedLang: string,
): boolean {
  if (storedLang !== selectedLang) return false;
  return Boolean(translations?.some((text) => String(text || "").trim()));
}

/** 进度文案。`已翻译 128/500`，不带百分比——用户关心的是还剩多少条。 */
export function progressLabel(lang: string, done: number, total: number): string {
  return `翻译成${languageLabel(lang)}… ${Math.min(done, total)}/${total}`;
}
