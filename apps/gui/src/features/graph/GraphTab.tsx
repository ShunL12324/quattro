// The commits of a repository (#card-606): the lines of its branches, what each commit did, who made it and when,
// and the branches that stand at it. A commit opens as a page; the rest is on the right click. Drawn only where it
// is in view and read a page at a time; new commits arrive by themselves.
import { useVirtualizer } from "@tanstack/react-virtual";
import type { MouseEvent } from "react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { type Graph, type GraphCommit, type GraphWorktree, type Member } from "../../lib/api";
import { timeAgo } from "../../lib/format";
import { commitWebUrl, webHostName } from "../../lib/gitWeb";
import { openExternalUrl } from "../../lib/reveal";
import { EMPTY, groupChanges, teamOf, useStore } from "../../lib/store";
import { type Action, Actions, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { PaneState } from "../../ui/PaneState";
import { Select } from "../../ui/Select";
import { tip } from "../../ui/tooltip";
import { DiffPage } from "../changes/DiffReader";
import { type Step } from "../panel/DetailPage";
import { useLoadedDetail } from "../panel/useLoadedDetail";
import { LANE_COLORS, layoutGraph, type RowLayout } from "./layout";

const ROW_H = 44;
const MID = ROW_H / 2;
const LANE_W = 12;
const PAD_X = 6;
const MAX_DISPLAY_COLS = 6;
const PAGE_SIZE = 80;

const laneStroke = (color: number) => `var(--graph-lane-${((color % LANE_COLORS) + LANE_COLORS) % LANE_COLORS})`;

const GraphSvg = memo(function GraphSvg({
  row,
  isHead,
  svgWidth,
}: {
  row: RowLayout;
  isHead: boolean;
  svgWidth: number;
}) {
  const x = (col: number) => PAD_X + Math.min(col, MAX_DISPLAY_COLS - 1) * LANE_W;
  const cx = x(row.col);
  const dotColor = laneStroke(row.color);

  return (
    <svg className="graph-svg" width={svgWidth} height={ROW_H} viewBox={`0 0 ${svgWidth} ${ROW_H}`} aria-hidden="true">
      {row.segments.map((seg) => {
        const segKey = `${seg.kind}:${seg.fromCol}:${seg.toCol}`;
        const x1 = x(seg.fromCol);
        const x2 = x(seg.toCol);
        const stroke = laneStroke(seg.color);
        if (seg.kind === "pass") {
          return <line key={segKey} className="graph-rail" x1={x1} y1={0} x2={x1} y2={ROW_H} stroke={stroke} />;
        }
        if (seg.kind === "in") {
          if (x1 === x2) {
            return <line key={segKey} className="graph-rail" x1={x1} y1={0} x2={x2} y2={MID} stroke={stroke} />;
          }
          return (
            <path
              key={segKey}
              className="graph-rail"
              d={`M ${x1} 0 C ${x1} ${MID * 0.55}, ${x2} ${MID * 0.45}, ${x2} ${MID}`}
              stroke={stroke}
            />
          );
        }
        if (x1 === x2) {
          return <line key={segKey} className="graph-rail" x1={x1} y1={MID} x2={x2} y2={ROW_H} stroke={stroke} />;
        }
        return (
          <path
            key={segKey}
            className="graph-rail"
            d={`M ${x1} ${MID} C ${x1} ${MID + MID * 0.55}, ${x2} ${MID + MID * 0.45}, ${x2} ${ROW_H}`}
            stroke={stroke}
          />
        );
      })}
      {isHead && <circle className="graph-head-ring" cx={cx} cy={MID} r={6.5} stroke={dotColor} />}
      {row.isMerge ? (
        <circle className="graph-dot graph-dot--merge" cx={cx} cy={MID} r={4} stroke={dotColor} />
      ) : (
        <circle className="graph-dot" cx={cx} cy={MID} r={3.5} fill={dotColor} />
      )}
    </svg>
  );
});

export function GraphTab({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["changes", "common"]);
  const api = useStore((s) => s.api)!;
  const members = useStore((s) => teamOf(s, groupId));
  const forms = useForms(members);
  const changes = useStore((s) => groupChanges(s, groupId));
  const changesSeq = useStore((s) => s.changesSeq);

  const memberByLower = useMemo(() => {
    const map = new Map<string, Member>();
    for (const m of members) map.set(m.name.toLowerCase(), m);
    return map;
  }, [members]);

  // Fingerprint of latest commit tips from /changes so new commits trigger a live graph refresh.
  const tipKey = useMemo(() => {
    const roots = changes?.roots ?? EMPTY;
    return roots.map((r) => `${r.path}:${r.branch}:${r.recent[0]?.sha ?? ""}:${r.ahead[0]?.sha ?? ""}`).join("|");
  }, [changes]);

  const [selectedRoot, setSelectedRoot] = useState<string | undefined>(undefined);
  const [graph, setGraph] = useState<Graph | null>(null);
  const [commits, setCommits] = useState<GraphCommit[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [moreErr, setMoreErr] = useState<unknown>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const pageGen = useRef(0);

  // Open commit diff in the main-area reader (reusing D7's DiffView).
  // the commit clicked (marked at once) and the one shown with its diff (#card-632)
  const detail = useLoadedDetail((c: GraphCommit) =>
    graph?.root ? api.diff(groupId, graph.root, c.sha) : Promise.reject(new Error("no repository")),
  );
  const open = detail.shown?.item ?? null;
  const current = detail.asked;
  const showCommit = detail.show;
  const setOpen = (c: GraphCommit | null) => (c ? showCommit(c) : detail.close());

  // Right-click context menu state.
  const [menu, setMenu] = useState<{ commit: GraphCommit; pos: { x: number; y: number } } | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);

  // Where the list starts in the tab's scrolled content (the virtualizer's scrollMargin). Measured
  // against the tab itself: offsetTop would count from the nearest positioned ancestor, above the
  // member list and the tab bar, and put the drawn rows that far off (#809). Measured again when
  // the header above the list changes height, and when the tab shows again after being hidden.
  const hasList = commits.length > 0;
  useLayoutEffect(() => {
    const el = listRef.current;
    const scroller = el?.closest<HTMLElement>(".panel-tab") ?? null;
    setScrollEl(scroller);
    if (!el || !scroller) return;
    const measure = () => {
      // hidden (Activity): nothing to measure until it shows again
      if (!scroller.clientHeight) return;
      const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop;
      setScrollMargin(Math.round(top + scroller.scrollTop));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(scroller);
    for (const before of el.parentElement?.children ?? []) if (before !== el) watch.observe(before);
    return () => watch.disconnect();
  }, [hasList, graph?.root]);

  // Load page 1 whenever group, selected repo root, or live commit tips change.
  useEffect(() => {
    const gen = ++pageGen.current;
    let live = true;
    setErr(null);
    setMoreErr(null);
    setLoadingMore(false);
    api.graph(groupId, { root: selectedRoot, limit: PAGE_SIZE }).then(
      (res) => {
        if (!live) return;
        setGraph(res);
        setCommits(res.commits);
        setHasMore(res.has_more);
        setNextBefore(res.next_before);
        setLoading(false);
      },
      (e) => {
        if (!live) return;
        setErr(e);
        setLoading(false);
      },
    );
    return () => {
      live = false;
      if (pageGen.current === gen) pageGen.current += 1;
    };
  }, [api, groupId, selectedRoot, tipKey, changesSeq, refreshTick]);

  const loadMore = useCallback(() => {
    if (!hasMore || !nextBefore || loadingMore || !graph) return;
    const gen = pageGen.current;
    setMoreErr(null);
    setLoadingMore(true);
    api
      .graph(groupId, { root: graph.root, limit: PAGE_SIZE, before: nextBefore })
      .then(
        (res) => {
          if (pageGen.current !== gen) return;
          setCommits((prev) => {
            const seen = new Set(prev.map((c) => c.sha));
            const fresh = res.commits.filter((c) => !seen.has(c.sha));
            return fresh.length ? [...prev, ...fresh] : prev;
          });
          setHasMore(res.has_more);
          setNextBefore(res.next_before);
        },
        (e) => {
          if (pageGen.current !== gen) return;
          setMoreErr(e);
        },
      )
      .finally(() => {
        if (pageGen.current === gen) setLoadingMore(false);
      });
  }, [api, groupId, graph, hasMore, loadingMore, nextBefore]);

  const layout = useMemo(() => layoutGraph(commits), [commits]);
  const displayCols = Math.min(Math.max(layout.maxCols, 1), MAX_DISPLAY_COLS);
  const svgWidth = PAD_X * 2 + (displayCols - 1) * LANE_W;

  const virtualizer = useVirtualizer({
    count: commits.length,
    getScrollElement: () => scrollEl,
    estimateSize: () => ROW_H,
    overscan: 8,
    scrollMargin,
  });

  const virtualItems = virtualizer.getVirtualItems();
  const lastIndex = virtualItems.length > 0 ? virtualItems[virtualItems.length - 1].index : -1;

  // Auto-page when scrolling near the end of loaded commits.
  useEffect(() => {
    if (lastIndex >= commits.length - 12 && hasMore && !loadingMore && !moreErr && !err && commits.length > 0) {
      loadMore();
    }
  }, [lastIndex, commits.length, hasMore, loadingMore, moreErr, err, loadMore]);

  const openMenu = (e: MouseEvent, commit: GraphCommit) => {
    e.preventDefault();
    setMenu({ commit, pos: { x: e.clientX, y: e.clientY } });
  };

  const menuItems: Action[] = useMemo(() => {
    if (!menu) return [];
    const c = menu.commit;
    const web = graph?.web;
    const commitUrl = commitWebUrl(web, c.sha);
    return [
      {
        id: "diff",
        label: t("graph.openDiff"),
        icon: "diff",
        onSelect: () => showCommit(c),
      },
      {
        id: "copy-short",
        label: t("graph.copyShort"),
        icon: "copy",
        meta: c.short,
        separatorBefore: true,
        onSelect: () => void navigator.clipboard.writeText(c.short),
      },
      {
        id: "copy-full",
        label: t("graph.copyFull"),
        icon: "copy",
        onSelect: () => void navigator.clipboard.writeText(c.sha),
      },
      ...(web && commitUrl
        ? [
            {
              id: "open-web",
              label: t("graph.openWeb", { host: webHostName(web) }),
              icon: "external",
              separatorBefore: true,
              onSelect: () => void openExternalUrl(commitUrl),
            },
          ]
        : []),
    ];
  }, [menu, graph?.web, t, showCommit]);

  // ← → in an open commit: the neighbouring commits of the graph, kept in view behind the dialog
  const stepFrom = current ?? open;
  const openAt = stepFrom ? commits.findIndex((c) => c.sha === stepFrom.sha) : -1;
  const goTo = (i: number) => {
    virtualizer.scrollToIndex(i, { align: "auto" });
    setOpen(commits[i]);
  };
  const step: Step | undefined =
    openAt < 0
      ? undefined
      : {
          at: openAt + 1,
          of: commits.length,
          prev: openAt > 0 ? () => goTo(openAt - 1) : undefined,
          next: openAt < commits.length - 1 ? () => goTo(openAt + 1) : undefined,
        };

  const jumpToWorktree = (wt: GraphWorktree) => {
    const idx = commits.findIndex((c) => c.sha === wt.head);
    if (idx >= 0) {
      virtualizer.scrollToIndex(idx, { align: "center" });
      setOpen(commits[idx]);
      return;
    }
    if (!wt.head) return;
    const short = wt.head.slice(0, 7);
    setOpen({
      sha: wt.head,
      short,
      parents: [],
      subject: wt.branch || short,
      author: wt.owner ?? "",
      committed_at: "",
      refs: [],
    });
  };

  const linkedWorktrees = useMemo(() => {
    if (!graph || graph.worktrees.length <= 1) return EMPTY;
    // Member-owned worktrees first, then current HEAD, then remaining worktrees.
    return [...graph.worktrees].sort((a, b) => {
      const aScore = a.owner ? 0 : a.branch === graph.head ? 1 : 2;
      const bScore = b.owner ? 0 : b.branch === graph.head ? 1 : 2;
      return aScore - bScore;
    });
  }, [graph]);

  const refresh = () => setRefreshTick((n) => n + 1);
  const headItems: Action[] = [
    ...linkedWorktrees.map((wt) => ({
      id: wt.path,
      label: wt.branch,
      icon: "branch",
      meta: wt.owner ?? undefined,
      onSelect: () => jumpToWorktree(wt),
    })),
    {
      id: "refresh",
      label: t("graph.refresh"),
      icon: "retry",
      separatorBefore: linkedWorktrees.length > 0,
      onSelect: refresh,
    },
  ];

  return (
    <>
      <div className="graph-tab">
        {graph && (
          <div className="graph-head">
            <div className="graph-head-row">
              {graph.roots.length > 1 ? (
                <div className="graph-repo-select">
                  <Select
                    label={t("graph.repo")}
                    value={graph.root}
                    onChange={(path) => {
                      setOpen(null);
                      setCommits([]);
                      setHasMore(false);
                      setNextBefore(null);
                      setMoreErr(null);
                      setLoading(true);
                      setSelectedRoot(path);
                    }}
                    items={graph.roots.map((r) => ({ id: r.path, label: r.name }))}
                  />
                </div>
              ) : (
                <span className="graph-repo-label clip fill">
                  {[graph.root_name, graph.head].filter(Boolean).join(" · ")}
                </span>
              )}
              <Actions compact label={t("graph.more")} items={headItems} />
            </div>
          </div>
        )}

        {err && commits.length === 0 ? (
          <PaneState text={t("graph.failed")} error={err} onRetry={refresh} />
        ) : loading && commits.length === 0 ? (
          <PaneState loading text={t("graph.loading")} />
        ) : commits.length === 0 ? (
          <PaneState text={t("graph.empty")} />
        ) : (
          <div ref={listRef} className="graph-list" style={{ height: `${virtualizer.getTotalSize()}px` }}>
            {virtualItems.map((vi) => {
              const c = commits[vi.index];
              const row = layout.rows[vi.index];
              if (!c || !row) return null;
              const authorMember = memberByLower.get(c.author.toLowerCase());
              const when = timeAgo(c.committed_at);
              // a branch and its copy on the server at the same commit are one name
              const names = c.refs.filter(
                (r) => r.kind !== "remote" || !c.refs.some((o) => o.kind !== "remote" && r.name.endsWith(`/${o.name}`)),
              );
              return (
                <div
                  key={c.sha}
                  role="button"
                  tabIndex={0}
                  className={`graph-row${c.is_head ? " is-head" : ""}`}
                  style={{ transform: `translateY(${vi.start - scrollMargin}px)` }}
                  aria-current={current?.sha === c.sha ? "page" : undefined}
                  onClick={() => setOpen(c)}
                  onKeyDown={(e) => {
                    if (isContextMenuKey(e)) {
                      e.preventDefault();
                      setMenu({ commit: c, pos: anchorFromElement(e.currentTarget) });
                      return;
                    }
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setOpen(c);
                    }
                  }}
                  onContextMenu={(e) => openMenu(e, c)}
                >
                  <GraphSvg row={row} isHead={!!c.is_head} svgWidth={svgWidth} />
                  <span className="graph-body">
                    <span className="graph-top">
                      <span className="graph-subject clip">{c.subject}</span>
                      {when && <span className="graph-time">{when}</span>}
                    </span>
                    <span className="graph-meta">
                      {authorMember && <Avatar form={forms[authorMember.name]} seed={authorMember.name} size="sm" />}
                      <span className="graph-author">{c.author}</span>
                      {names.length > 0 && (
                        <span
                          className="graph-refs"
                          data-head={c.is_head ? "true" : undefined}
                          {...tip(names.map((r) => r.name).join("\n"), { clipped: true })}
                        >
                          <Icon name="branch" size={12} />
                          <span className="clip">{names.map((r) => r.name).join(", ")}</span>
                        </span>
                      )}
                    </span>
                  </span>
                </div>
              );
            })}
          </div>
        )}

        <GraphFoot
          err={err}
          moreErr={moreErr}
          hasCommits={commits.length > 0}
          hasMore={hasMore}
          loadingMore={loadingMore}
          onRefresh={refresh}
          onLoadMore={loadMore}
        />
      </div>

      {menu && (
        <ContextMenu label={t("graph.actions")} items={menuItems} pos={menu.pos} onClose={() => setMenu(null)} />
      )}

      {open && (
        <DiffPage
          back={t("graph.title")}
          detail={detail}
          step={step}
          shows={open.sha}
          title={open.subject}
          sub={[graph && graph.roots.length > 1 && graph.root_name, open.author, timeAgo(open.committed_at), open.short]
            .filter(Boolean)
            .join(" · ")}
        />
      )}
    </>
  );
}

function GraphFoot({
  err,
  moreErr,
  hasCommits,
  hasMore,
  loadingMore,
  onRefresh,
  onLoadMore,
}: {
  err: unknown;
  moreErr: unknown;
  hasCommits: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onRefresh: () => void;
  onLoadMore: () => void;
}) {
  const { t } = useTranslation(["changes"]);
  if (moreErr) {
    return (
      <div className="graph-foot">
        <PaneState text={t("graph.failed")} error={moreErr} onRetry={onLoadMore} />
      </div>
    );
  }
  if (err && hasCommits) {
    return (
      <div className="graph-foot">
        <PaneState text={t("graph.failed")} error={err} onRetry={onRefresh} />
      </div>
    );
  }
  if (!err && hasMore) {
    return (
      <div className="graph-foot">
        <button type="button" className="btn mini ghost" disabled={loadingMore} onClick={onLoadMore}>
          {loadingMore ? t("graph.loadingMore") : t("graph.loadMore")}
        </button>
      </div>
    );
  }
  return null;
}
