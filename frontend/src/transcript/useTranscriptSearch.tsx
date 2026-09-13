/**
 * 转录内搜索的状态机。
 *
 * 老实现（static/detail.js:565-700，已删除）在交互上是全站少数**做对了**的地方，
 * 这些行为一条都不许退化，因此在这里逐条复刻并加了注释说明为什么：
 *
 *   · debounce 140ms —— 长转录里每敲一个字都全量重算命中会掉帧
 *   · **输入法组字保护** —— 中文/日文打「zhuanlu」的过程中每一个字母都会触发
 *     input 事件；组字期间搜索等于在搜一串拼音，命中数会疯狂跳动
 *   · Enter / Shift+Enter 前后跳转
 *   · **两级 Esc** —— 有搜索词先清空并留在搜索态，已经空了才退出。
 *     一级 Esc 直接退出的话，手一抖整条搜索就没了
 *   · 接管 ⌘F / Ctrl+F —— 浏览器原生查找不认识我们的命中计数，
 *     也跳不到折叠段落里被裁掉的那几行
 *   · 每个按钮的 aria-label 都带快捷键（在 SearchBar.tsx 里）
 *
 * 与老实现唯一的结构性差别：**「当前是第几处」不进 React state 的渲染路径**。
 * 命中标记由 `decorate` 渲染成 `<mark data-hit="row:offset">`，而「当前那一处」
 * 由本文件直接写 `data-current` 属性——和播放跟随高亮同一条路子（useHighlight）。
 * 若把它接进 props，一条 1000 句的转录每按一次 Enter 就要重渲染上百个段落。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";

import { plainSentence, type SentenceDecorator } from "./Paragraph";
import { collectHits, hitKey, splitMatches, stepHit, type SearchHit } from "./search";

/** 与老实现一致。再短会在长转录上掉帧，再长打字时会觉得「慢半拍」。 */
export const SEARCH_DEBOUNCE_MS = 140;

export interface TranscriptSearchOptions {
  /** 当前视图下每一行的可搜文本。必须是稳定引用（useMemo）。 */
  rows: readonly string[];
  /** 把某一行带进视野：展开折叠段落并滚动。必须是稳定引用。 */
  reveal: (row: number) => void;
  /** 命中所在的容器。用来找 `<mark data-hit>`，不做全文档查询。 */
  rootRef: RefObject<HTMLElement | null>;
}

export interface TranscriptSearch {
  open: boolean;
  /** 输入框里的原文（受控值）。组字期间它在变，`query` 不变。 */
  input: string;
  /** 已生效的搜索词。命中、计数、标记全部按它算。 */
  query: string;
  hits: readonly SearchHit[];
  index: number;
  /** 「仅显示命中段落」。 */
  filter: boolean;
  /** 传给正文的逐句装饰器。**稳定引用**，只有 query 变才换身份。 */
  decorate: SentenceDecorator;
  inputRef: RefObject<HTMLInputElement | null>;
  toggleRef: RefObject<HTMLButtonElement | null>;
  openSearch: () => void;
  closeSearch: () => void;
  setInput: (value: string) => void;
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  /** 输入框的 keydown：Enter / Shift+Enter / 两级 Esc。 */
  onInputKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  goto: (delta: number) => void;
  clear: () => void;
  toggleFilter: () => void;
}

export function useTranscriptSearch({
  rows,
  reveal,
  rootRef,
}: TranscriptSearchOptions): TranscriptSearch {
  const [open, setOpen] = useState(false);
  const [input, setInputState] = useState("");
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(-1);
  const [filter, setFilter] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const timer = useRef(0);
  /** 输入法正在组字。期间一切都不搜。 */
  const composing = useRef(false);
  /** 上一处被标成 current 的 `<mark>`。只为了把属性摘掉，不参与渲染。 */
  const marked = useRef<HTMLElement | null>(null);

  const hits = useMemo(() => collectHits(rows, query), [rows, query]);

  /**
   * `decorate` 的身份只跟 query 走。
   *
   * ⚠ 这是整块搜索的性能命门：它是 memo 段落的一个 prop，每换一次身份，
   * 上百个段落全部重渲染。所以「当前第几处」绝不能进这个闭包。
   * query 为空时直接返回共享的 plainSentence，连一层片段包装都不做。
   */
  const decorate = useMemo<SentenceDecorator>(() => {
    if (!query) return plainSentence;
    return (text, row) => {
      const pieces = splitMatches(text, query);
      if (pieces.length === 1) return text;
      return pieces.map((piece) =>
        piece.hit ? (
          // data-hit 既是样式钩子也是跳转时的定位键（`row:offset`）：
          // 一次 querySelector 就能找到那一处，不必把「当前第几处」推进 props。
          <mark key={piece.offset} data-hit={`${row}:${piece.offset}`}>
            {piece.text}
          </mark>
        ) : (
          <span key={piece.offset}>{piece.text}</span>
        ),
      );
    };
  }, [query]);

  /** 搜索词或行集合变了：回到第一处。与老实现的 resetIndex 行为一致。 */
  useEffect(() => {
    setIndex(hits.length ? 0 : -1);
  }, [hits]);

  const current = index >= 0 ? hits[index] : undefined;
  const currentKey = current ? hitKey(current) : "";
  const currentRow = current ? current.row : -1;

  /**
   * 把当前那一处标出来并带进视野。
   *
   * 顺序是有讲究的：先 `reveal(row)` 展开所在段落（它是一次 setState，
   * 与本次 index 变更同批），等这个 effect 跑的时候 DOM 已经展开，
   * 再去找 `<mark>` 才找得到没有被 line-clamp 裁掉的那一处。
   * 老实现在这里靠的是 `.click()` 展开按钮（detail.js:645）——同样的意图，
   * 只是它没有 React 的提交时机可用。
   */
  useEffect(() => {
    const previous = marked.current;
    if (previous) {
      previous.removeAttribute("data-current");
      marked.current = null;
    }
    if (!currentKey || currentRow < 0) return;
    reveal(currentRow);

    const land = () => {
      const root = rootRef.current;
      if (!root) return;
      const node = root.querySelector<HTMLElement>(`[data-hit="${currentKey}"]`);
      if (!node) return;
      node.setAttribute("data-current", "true");
      marked.current = node;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      node.scrollIntoView({
        block: "center",
        behavior: reduced || document.hidden ? "auto" : "smooth",
      });
    };

    // 折叠是 CSS 的 max-height + overflow:hidden，被裁掉的那几行**在 DOM 里**，
    // 所以 querySelector 现在就找得到——但它此刻的位置还在裁掉的区域里，
    // 直接滚过去会落在错的地方。等 reveal 触发的那次重渲染画完再滚。
    // 页面不可见时 rAF 停摆，那就同步落地（此时也没有「滚到哪」可言）。
    if (document.hidden) {
      land();
      return;
    }
    const frame = requestAnimationFrame(land);
    return () => cancelAnimationFrame(frame);
  }, [currentKey, currentRow, reveal, rootRef]);

  useEffect(() => {
    return () => {
      window.clearTimeout(timer.current);
    };
  }, []);

  const schedule = useCallback((value: string) => {
    window.clearTimeout(timer.current);
    // 组字中：等 compositionend 再排。中途搜的是拼音串，命中数会乱跳。
    if (composing.current) return;
    timer.current = window.setTimeout(() => setQuery(value.trim()), SEARCH_DEBOUNCE_MS);
  }, []);

  const setInput = useCallback(
    (value: string) => {
      setInputState(value);
      schedule(value);
    },
    [schedule],
  );

  const onCompositionStart = useCallback(() => {
    composing.current = true;
    window.clearTimeout(timer.current);
  }, []);

  const onCompositionEnd = useCallback(() => {
    composing.current = false;
    // 组完字立刻排一次：用户此刻已经打完一个完整的词。
    schedule(inputRef.current?.value ?? "");
  }, [schedule]);

  /**
   * 开合之后焦点该落在哪。
   *
   * ⚠ 刻意**不用** requestAnimationFrame。面板被藏起来时（切到别的标签页、
   * 浏览器面板收起）rAF 会停摆，焦点就永远不落地——真实浏览器里实测到过：
   * 按 Esc 退出搜索后焦点仍留在 body 上，键盘用户站在原地。
   * 用 effect：它在提交之后同步跑，元素此刻已经在 DOM 里，且与页面可见性无关。
   */
  const focusAfter = useRef<"input" | "toggle" | null>(null);

  const openSearch = useCallback(() => {
    focusAfter.current = "input";
    setOpen(true);
  }, []);

  const closeSearch = useCallback(() => {
    // 焦点还给触发按钮。老实现这一条做对了（closeSearch，detail.js:683），
    // 而它别的 5 个菜单关闭后都把焦点丢在 body 上（审计 F3）。
    focusAfter.current = "toggle";
    setOpen(false);
  }, []);

  useEffect(() => {
    const want = focusAfter.current;
    if (!want) return;
    focusAfter.current = null;
    if (want === "input") {
      const node = inputRef.current;
      if (!node) return;
      node.focus();
      node.select();
      return;
    }
    toggleRef.current?.focus();
  }, [open]);

  const clear = useCallback(() => {
    window.clearTimeout(timer.current);
    setInputState("");
    setQuery("");
    inputRef.current?.focus();
  }, []);

  // goto 要用**此刻**的命中总数，但它自己必须是恒定引用（它是按钮的 onClick）。
  const hitsRef = useRef(hits);
  hitsRef.current = hits;

  const goto = useCallback((delta: number) => {
    setIndex((at) => stepHit(at, delta, hitsRef.current.length));
  }, []);

  const onInputKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      const native = event.nativeEvent as KeyboardEvent & { keyCode?: number };
      // 三重判定，与 useEnterSubmit 同一套：标志位 / isComposing / keyCode 229。
      if (composing.current || native.isComposing || native.keyCode === 229) return;

      if (event.key === "Enter") {
        event.preventDefault();
        window.clearTimeout(timer.current);
        const typed = event.currentTarget.value.trim();
        if (typed !== query) {
          // debounce 还没落地就按了回车：立刻生效，命中回到第一处。
          setQuery(typed);
          return;
        }
        goto(event.shiftKey ? -1 : 1);
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        // 不让它冒到全局：全局 Esc 会去关菜单、退出全屏，那不是用户此刻的意思。
        event.stopPropagation();
        if (event.currentTarget.value) clear();
        else closeSearch();
      }
    },
    [query, goto, clear, closeSearch],
  );

  const toggleFilter = useCallback(() => setFilter((value) => !value), []);

  /**
   * ⌘F / Ctrl+F。
   * 老实现绑在 document 上（detail.js:1956）。这里同样绑 document——
   * 用户按 ⌘F 时焦点可能在播放器、在右栏、在任何地方，绑在面板上就收不到。
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.key !== "f" && event.key !== "F") return;
      event.preventDefault();
      openSearch();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [openSearch]);

  return {
    open,
    input,
    query,
    hits,
    index,
    filter,
    decorate,
    inputRef,
    toggleRef,
    openSearch,
    closeSearch,
    setInput,
    onCompositionStart,
    onCompositionEnd,
    onInputKeyDown,
    goto,
    clear,
    toggleFilter,
  };
}
