// A series' page: its parts' notes one after another, under an overview of the whole, with the
// contents beside them (on a phone, behind a button at the top) following what is being read.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ExportFormat, SeriesDetail } from "@verbatim/contract";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { api, saveFile } from "../../api/client";
import { describeError, isApiError } from "../../api/errors";
import { applySeriesSummary, keys, providersQuery, seriesQuery } from "../../api/queries";
import { ErrorNote, Loading } from "../../components/common";
import { Icon } from "../../components/Icon";
import { Menu, MenuItem } from "../../components/Menu";
import { TopBarActions, TopBarBack, TopBarMenu } from "../../components/TopBar";
import { showToast, toast } from "../../components/toast";
import { exportFilename, platformLabel, splitHashtags } from "../../lib/format";
import { useReducedMotion } from "../../lib/useMediaQuery";
import { useTitle } from "../../lib/useTitle";
import { exportFormats, TitleField } from "../detail/DetailHeader";
import { Markdown } from "../detail/Markdown";
import {
  currentPart,
  formatLength,
  overviewView,
  partFlag,
  partName,
  partsCount,
  partWithoutNotes,
} from "./view";
import "../detail/detail.css";
import "./series.css";

type Part = SeriesDetail["parts"][number];

const partId = (index: number) => `part-${index}`;

export function SeriesPage({ id }: { id: string }) {
  const series = useQuery(seriesQuery(id));
  const detail = series.data;
  const gone = series.isLoadingError && isApiError(series.error, "not_found");
  useTitle(detail ? splitHashtags(detail.series.title).text || detail.series.title : null);

  if (!detail) {
    return (
      <main className="message-page">
        <TopBarBack label="返回视频库" />
        {!series.isLoadingError ? (
          <Loading />
        ) : gone ? (
          <>
            <span className="message-page-icon">
              <Icon name="video_library" />
            </span>
            <h1>合集不存在</h1>
            <p>可能已被删除，或者链接不对。</p>
            <Link to="/" className="btn btn-card">
              回到视频库
            </Link>
          </>
        ) : (
          <ErrorNote message={describeError(series.error)} onRetry={() => void series.refetch()} />
        )}
      </main>
    );
  }
  return <SeriesView detail={detail} refreshError={series.isRefetchError ? series.error : null} />;
}

function SeriesView({ detail, refreshError }: { detail: SeriesDetail; refreshError: unknown }) {
  const { series, parts } = detail;
  const length = formatLength(series.durationMs);
  const reading = useReading(parts.map((p) => p.index));
  const current = parts.find((p) => p.index === reading.current) ?? parts[0];

  return (
    <main className="sp">
      <SeriesBar detail={detail} />
      <Contents parts={parts} current={reading.current} onJump={reading.jump} at={current} />
      <div className="sp-main">
        <header className="sp-head">
          <div className="heading-meta">
            <span>{platformLabel[series.platform]}</span>
            <span>{partsCount(series)} 节</span>
            {length ? <span>{length}</span> : null}
          </div>
          <SeriesTitle series={series} />
        </header>
        {refreshError ? <ErrorNote message={`刷新失败：${describeError(refreshError)}`} /> : null}
        <Overview detail={detail} />
        {parts.map((part) => (
          <PartSection key={part.video.id} part={part} />
        ))}
      </div>
    </main>
  );
}

/**
 * The series' name, renamed in place with a tap on it (emptied, it goes back to the name taken
 * from the source), and the source's own title in a quiet line below when it says more.
 */
function SeriesTitle({ series }: { series: SeriesDetail["series"] }) {
  const client = useQueryClient();
  const [renaming, setRenaming] = useState(false);
  const title = splitHashtags(series.title).text || series.title;
  const source = series.sourceTitle ? splitHashtags(series.sourceTitle).text : "";
  const rename = useMutation({
    mutationFn: (next: string) =>
      api("renameSeries", { params: { id: series.id }, body: { title: next } }),
    onSuccess: (summary) => {
      applySeriesSummary(client, summary);
      setRenaming(false);
    },
    onError: (e) => toast.error(`改名失败：${describeError(e)}`),
  });
  return (
    <>
      {renaming ? (
        <TitleField
          initial={series.title}
          maxLength={200}
          pending={rename.isPending}
          placeholder="留空则用原标题的简称"
          onCancel={() => setRenaming(false)}
          onSave={(next) => {
            // Nothing changed: the same name, or emptied while it is the source's already.
            if (next === series.title || (next === "" && !series.titleEdited)) setRenaming(false);
            else rename.mutate(next);
          }}
        />
      ) : (
        <h1 className="sp-title">
          <button
            type="button"
            className="sp-title-btn"
            title="改名"
            onClick={() => setRenaming(true)}
          >
            {title || "（无标题）"}
            <Icon name="edit" className="sp-title-edit" />
            <span className="sr-only">（改名）</span>
          </button>
        </h1>
      )}
      {source && source !== title ? (
        <p className="sp-source" title={series.sourceTitle ?? undefined}>
          {source}
        </p>
      ) : null}
    </>
  );
}

/** Back, export of every part's transcript, and the series on its own site. */
function SeriesBar({ detail }: { detail: SeriesDetail }) {
  const { series } = detail;
  const exportRef = useRef<HTMLButtonElement>(null);
  const exportMenu = useId();
  const ready = detail.parts.some((part) => part.video.transcript.state === "ready");
  const exporter = useMutation({
    mutationFn: (format: ExportFormat) =>
      api("exportSeries", { params: { id: series.id }, query: { format } }),
    onSuccess: (file, format) => {
      saveFile(file, exportFilename(series.title, format));
      showToast("已开始下载", { icon: "download" });
    },
    onError: (e) =>
      toast.error(`导出失败：${describeError(e, { conflict: "还没有一节转录完成" })}`),
  });
  const items = (
    <>
      <span className="menu-label">{ready ? "导出整套原文为" : "还没有一节转录完成"}</span>
      {exportFormats.map(({ format, label }) => (
        <MenuItem
          key={format}
          disabled={!ready || exporter.isPending}
          onSelect={() => exporter.mutate(format)}
        >
          {label}
        </MenuItem>
      ))}
    </>
  );
  return (
    <>
      <TopBarBack label="返回视频库" />
      <TopBarActions>
        <button
          ref={exportRef}
          type="button"
          className="tb-export"
          popoverTarget={exportMenu}
          disabled={exporter.isPending}
        >
          <Icon name="ios_share" />
          {exporter.isPending ? "导出中…" : "导出整套原文"}
          <Icon name="expand_more" className="tb-export-caret" />
        </button>
        <Menu id={exportMenu} anchor={exportRef} className="menu-wide">
          {items}
        </Menu>
        {series.sourceUrl ? (
          <a
            className="tb-export"
            href={series.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <Icon name="open_in_new" />
            在原站打开
          </a>
        ) : null}
      </TopBarActions>
      <TopBarMenu>
        {items}
        {series.sourceUrl ? (
          <>
            <span className="menu-sep" />
            <MenuItem icon="open_in_new" onSelect={() => window.open(series.sourceUrl ?? "")}>
              在原站打开
            </MenuItem>
          </>
        ) : null}
      </TopBarMenu>
    </>
  );
}

/** The parts in order, each with where its transcript stands; the one being read is marked. */
function Contents({
  parts,
  current,
  at,
  onJump,
}: {
  parts: readonly Part[];
  current: number | null;
  at: Part | undefined;
  onJump: (index: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const list = (
    <ol className="sp-toc-list" id={listId}>
      {parts.map((part) => {
        const flag = partFlag(part.video);
        return (
          <li key={part.video.id}>
            <a
              href={`#${partId(part.index)}`}
              className="sp-toc-item"
              aria-current={part.index === current ? "true" : undefined}
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
                event.preventDefault();
                setOpen(false);
                onJump(part.index);
              }}
            >
              <span className="sp-toc-no tabular">{part.index}</span>
              <span className="sp-toc-name">{partName(part.video.title)}</span>
              {flag?.tone === "quiet" ? (
                <span className="sp-flag">{flag.label}</span>
              ) : flag ? (
                <span className="sp-dot" title={flag.label}>
                  <span className="sr-only">{flag.label}</span>
                </span>
              ) : null}
            </a>
          </li>
        );
      })}
    </ol>
  );
  return (
    <nav className="sp-toc" aria-label="目录" data-open={open}>
      <button
        type="button"
        className="sp-toc-toggle"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="list" />
        <span className="sp-toc-toggle-label">目录</span>
        {at ? (
          <span className="sp-toc-toggle-at">
            {at.index} · {partName(at.video.title)}
          </span>
        ) : null}
        <Icon name="expand_more" className="sp-toc-caret" />
      </button>
      <h2 className="sp-toc-head">目录</h2>
      {list}
    </nav>
  );
}

/**
 * Which part is being read, as the page scrolls; `jump` brings a part's heading to the top. The
 * part jumped to stays marked until the person scrolls on their own: the page may not be able to
 * bring a part near the end all the way up, and the end of the page would mark the last one.
 */
function useReading(indices: readonly number[]) {
  const [current, setCurrent] = useState<number | null>(indices[0] ?? null);
  const pinned = useRef<number | null>(null);
  const reduced = useReducedMotion();
  const key = indices.join(",");

  const measure = useCallback(() => {
    if (pinned.current !== null) return;
    const sections = [...document.querySelectorAll<HTMLElement>("[data-part]")];
    const first = sections[0];
    if (!first) return;
    // The line a heading has to reach: just below what sticks at the top of the window.
    const line = (Number.parseFloat(getComputedStyle(first).scrollMarginTop) || 0) + 8;
    const scroller = document.scrollingElement ?? document.documentElement;
    const atEnd =
      window.scrollY > 0 && window.scrollY + window.innerHeight >= scroller.scrollHeight - 2;
    const found = currentPart(
      sections.map((el) => ({
        index: Number(el.dataset.part),
        top: el.getBoundingClientRect().top,
      })),
      line,
      atEnd,
    );
    if (found !== null) setCurrent(found);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when the parts change
  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      if (frame === 0)
        frame = requestAnimationFrame(() => {
          frame = 0;
          measure();
        });
    };
    // The person scrolls on their own: the jump's mark gives way to what they read.
    const release = () => {
      if (pinned.current === null) return;
      pinned.current = null;
      onScroll();
    };
    // Wheel, finger, keys, the scroll bar (a pointer down anywhere: also on the contents, just
    // before a jump marks the part it goes to).
    const by = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    for (const type of by) window.addEventListener(type, release, { passive: true });
    measure();
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      for (const type of by) window.removeEventListener(type, release);
    };
  }, [key, measure]);

  const jump = useCallback(
    (index: number) => {
      const target = document.getElementById(partId(index));
      if (!target) return;
      pinned.current = index;
      setCurrent(index);
      target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
    },
    [reduced],
  );

  return { current, jump };
}

/** The overview of the whole series, as far as it has got. */
function Overview({ detail }: { detail: SeriesDetail }) {
  const client = useQueryClient();
  const { overview, series } = detail;
  const asks = overview.state === "failed" || (overview.state === "none" && !!overview.error);
  const providers = useQuery({ ...providersQuery, enabled: asks });
  const noModel = providers.data ? !providers.data.slots.some((s) => s.slot === "llm") : false;
  const view = overviewView(overview, noModel);
  const rewrite = useMutation({
    mutationFn: () => api("regenerateSeriesOverview", { params: { id: series.id } }),
    onSuccess: (next) =>
      client.setQueryData<SeriesDetail>(keys.series(series.id), (old) =>
        old ? { ...old, overview: next } : old,
      ),
    onError: (e) => toast.error(describeError(e, { conflict: "还没有一节有笔记" })),
  });
  if (view.kind === "hidden") return null;
  const rewriteButton = (label: string) => (
    <button
      type="button"
      className="sp-rewrite"
      disabled={rewrite.isPending}
      onClick={() => rewrite.mutate()}
    >
      {rewrite.isPending ? "正在重写…" : label}
    </button>
  );
  return (
    <section className="sp-overview" aria-labelledby="sp-overview-head">
      <div className="sp-overview-top">
        <h2 id="sp-overview-head" className="sp-overview-head">
          整套概览
        </h2>
        {view.kind === "ready" && !view.stale ? rewriteButton("重写") : null}
      </div>
      {view.kind === "writing" ? (
        <p className="sp-quiet loading">{view.text}</p>
      ) : view.kind === "problem" ? (
        <p className="sp-problem">
          <Icon name="error" />
          <span>{view.text}</span>
          {view.settings ? (
            <Link to="/settings" hash="providers" className="sp-link">
              去设置
            </Link>
          ) : null}
          {view.rewrite ? rewriteButton("重写") : null}
        </p>
      ) : (
        <>
          {view.stale ? (
            <p className="sp-stale">
              <span>各节笔记有更新</span>
              {rewriteButton("重写")}
            </p>
          ) : null}
          <Markdown source={view.markdown} onSeek={() => undefined} shift={2} />
        </>
      )}
    </section>
  );
}

/** One part: its place and name, a way to its own page, and its notes (or why there are none). */
function PartSection({ part }: { part: Part }) {
  const navigate = useNavigate();
  const { video, notes } = part;
  const to = { to: "/videos/$id", params: { id: video.id } } as const;
  // A time in the notes opens the part's own page at that moment.
  const seek = (ms: number) => void navigate({ ...to, search: { t: ms } });
  return (
    <section className="sp-part" id={partId(part.index)} data-part={part.index}>
      <header className="sp-part-head">
        <h2 className="sp-part-title">
          <span className="sp-part-no tabular">第 {part.index} 节</span>
          <span>{partName(video.title)}</span>
        </h2>
        <Link {...to} className="sp-open">
          看原文和视频
          <Icon name="chevron_right" />
        </Link>
      </header>
      {notes ? (
        <Markdown source={notes.markdown} onSeek={seek} shift={2} />
      ) : (
        <p className="sp-quiet">{partWithoutNotes(video)}</p>
      )}
    </section>
  );
}
