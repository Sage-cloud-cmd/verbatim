/**
 * 全局搜索（⌘K）。
 *
 * 搜的是自己已完成任务的标题与字幕正文（`GET /api/search`），
 * 命中行深链到详情页的具体时间点（`/next/tasks/{id}#t=秒`）。
 *
 * 焦点陷阱、Esc 关闭、关闭后焦点还原全部交给底座的 Dialog（Radix），
 * 不再像老代码那样每个弹层各写一套（其中扩展弹窗干脆没有）。
 */
import { useEffect, useState } from "react";

import { Dialog } from "../components/Dialog";
import { Spinner } from "../components/Spinner";
import { searchTranscripts, type SearchResult } from "../api/tasks";
import { formatDuration } from "./format";
import { SearchIcon } from "../design/icons";
import styles from "./workbench.module.css";

const DEBOUNCE_MS = 280; // 与老代码一致
const MIN_QUERY = 2; // 后端 < 2 个字符直接返回空

export interface SearchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function SearchDialog({ open, onOpenChange }: SearchDialogProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const text = query.trim();
    if (text.length < MIN_QUERY) {
      setResults([]);
      setLoading(false);
      setError(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    const timer = window.setTimeout(() => {
      searchTranscripts(text, controller.signal)
        .then((payload) => {
          setResults(payload.results);
          setError(null);
        })
        .catch((caught: unknown) => {
          if (controller.signal.aborted) return;
          setError(caught instanceof Error ? caught.message : "搜索失败");
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, open]);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="搜索"
      description="在自己已完成的转录里搜标题和正文"
      size="lg"
    >
      <div className={styles.searchBox}>
        <SearchIcon size={18} />
        <input
          type="search"
          value={query}
          autoFocus
          placeholder="输入至少两个字"
          aria-label="搜索关键词"
          onChange={(event) => setQuery(event.target.value)}
        />
        {loading ? <Spinner size={16} label="搜索中" /> : null}
      </div>

      {error ? (
        <p className={styles.searchNote} role="alert">
          {error}
        </p>
      ) : null}

      {results.length > 0 ? (
        <div className={styles.searchResults}>
          {results.map((item) => (
            <div className={styles.searchGroup} key={item.task_id}>
              <a
                className={styles.searchGroupTitle}
                href={`/next/tasks/${encodeURIComponent(item.task_id)}`}
              >
                {item.title}
              </a>
              {item.hits.map((hit, index) => (
                <a
                  key={`${item.task_id}-${index}`}
                  className={styles.searchHit}
                  href={`/next/tasks/${encodeURIComponent(item.task_id)}#t=${Math.floor(hit.start)}`}
                >
                  <span className={styles.searchHitTime}>{formatDuration(hit.start) || "0:00"}</span>
                  <span>{hit.text}</span>
                </a>
              ))}
            </div>
          ))}
        </div>
      ) : null}

      {!loading && !error && query.trim().length >= MIN_QUERY && results.length === 0 ? (
        <p className={styles.searchNote}>没有匹配的内容。只会搜到已完成的转录。</p>
      ) : null}

      {query.trim().length < MIN_QUERY ? (
        <p className={styles.searchNote}>只搜索已完成的转录；命中行会直接跳到对应的时间点。</p>
      ) : null}
    </Dialog>
  );
}
