// The 图谱 tab (read-only git commit graph, #card-606): topological branch lanes with SVG curves,
// short hash, subject, author/member avatar, relative time, branch/tag/HEAD chips, worktree owners,
// click to open commit diff in the main-area reader (reusing D7's DiffView), right-click ContextMenu
// to copy hash, virtualized + paged for long histories, live refresh when commits land.
import { useVirtualizer } from "@tanstack/react-virtual";
import type { MouseEvent } from "react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { errorText, type Graph, type GraphCommit, inTauri, type Member } from "../../lib/api";
import { timeAgo } from "../../lib/format";
import { commitWebUrl, refWebUrl, webHostName, webUrlLabel } from "../../lib/gitWeb";
import { openExternalUrl } from "../../lib/reveal";
import { EMPTY, groupChanges, teamOf, useStore } from "../../lib/store";
import { type Action, ContextMenu } from "../../ui/Actions";
import { anchorFromElement, isContextMenuKey } from "../../ui/contextMenu";
import { Select } from "../../ui/Select";
import { tip } from "../../ui/tooltip";
import { DiffView } from "../changes/Diff";
import { Detail } from "../panel/Detail";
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
      {row.segments.map((seg, i) => {
        const x1 = x(seg.fromCol);
        const x2 = x(seg.toCol);
        const stroke = laneStroke(seg.color);
        if (seg.kind === "pass") {
          return <line key={i} className="graph-rail" x1={x1} y1={0} x2={x1} y2={ROW_H} stroke={stroke} />;
        }
        if (seg.kind === "in") {
          if (x1 === x2) {
            return <line key={i} className="graph-rail" x1={x1} y1={0} x2={x2} y2={MID} stroke={stroke} />;
          }
          return (
            <path
              key={i}
              className="graph-rail"
              d={`M ${x1} 0 C ${x1} ${MID * 0.55}, ${x2} ${MID * 0.45}, ${x2} ${MID}`}
              stroke={stroke}
            />
          );
        }
        if (x1 === x2) {
          return <line key={i} className="graph-rail" x1={x1} y1={MID} x2={x2} y2={ROW_H} stroke={stroke} />;
        }
        return (
          <path
            key={i}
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
  const [refreshTick, setRefreshTick] = useState(0);

  // Open commit diff in the main-area reader (reusing D7's DiffView).
  // the commit clicked (marked at once) and the one shown with its diff (#card-632)
  const detail = useLoadedDetail((c: GraphCommit) =>
    graph?.root
      ? api.diff(groupId, graph.root, c.sha).then((res) => res.text)
      : Promise.reject(new Error("no repository")),
  );
  const open = detail.shown?.item ?? null;
  const diff = detail.shown?.value;
  const diffErr = detail.shown?.error ?? null;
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
    let live = true;
    setErr(null);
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
    };
  }, [api, groupId, selectedRoot, tipKey, changesSeq, refreshTick]);

  const loadMore = useCallback(() => {
    if (!hasMore || !nextBefore || loadingMore || !graph) return;
    setLoadingMore(true);
    api
      .graph(groupId, { root: graph.root, limit: PAGE_SIZE, before: nextBefore })
      .then(
        (res) => {
          setCommits((prev) => {
            const seen = new Set(prev.map((c) => c.sha));
            const fresh = res.commits.filter((c) => !seen.has(c.sha));
            return fresh.length ? [...prev, ...fresh] : prev;
          });
          setHasMore(res.has_more);
          setNextBefore(res.next_before);
        },
        (e) => setErr(e),
      )
      .finally(() => setLoadingMore(false));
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
    if (lastIndex >= commits.length - 12 && hasMore && !loadingMore && commits.length > 0) {
      loadMore();
    }
  }, [lastIndex, commits.length, hasMore, loadingMore, loadMore]);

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

  const jumpToWorktree = (headSha: string) => {
    const idx = commits.findIndex((c) => c.sha === headSha);
    if (idx >= 0) {
      virtualizer.scrollToIndex(idx, { align: "center" });
      setOpen(commits[idx]);
    }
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

  const openBranch = open?.refs.find((r) => r.kind === "branch")?.name ?? graph?.head ?? undefined;

  return (
    <>
      <div className="graph-tab">
        <div className="graph-head">
          <div className="graph-head-row">
            {graph && graph.roots.length > 1 ? (
              <div className="graph-repo-select">
                <Select
                  label={t("graph.repo")}
                  value={graph.root}
                  onChange={(path) => {
                    setOpen(null);
                    setSelectedRoot(path);
                  }}
                  items={graph.roots.map((r) => ({ id: r.path, label: r.name }))}
                />
              </div>
            ) : (
              <span className="graph-repo-label fill">
                <Icon name="folder" size={14} />
                <span className="clip">{graph?.root_name || t("graph.title")}</span>
                {graph?.head && (
                  <span className="branch-path">
                    <Icon name="branch" size={13} />
                    <span className="clip">{graph.head}</span>
                  </span>
                )}
              </span>
            )}
            <button
              type="button"
              className="tool mini"
              aria-label={t("graph.refresh")}
              {...tip(t("graph.refresh"))}
              onClick={() => setRefreshTick((n) => n + 1)}
            >
              <Icon name="retry" size={14} />
            </button>
          </div>

          {linkedWorktrees.length > 0 && (
            <div className="graph-worktrees">
              {linkedWorktrees.map((wt) => {
                const ownerMember = wt.owner ? memberByLower.get(wt.owner.toLowerCase()) : undefined;
                return (
                  <button
                    key={wt.path}
                    type="button"
                    className="graph-wt-chip"
                    {...tip(wt.owner ? t("graph.worktreeTitle", { branch: wt.branch, owner: wt.owner }) : wt.branch)}
                    onClick={() => jumpToWorktree(wt.head)}
                  >
                    {ownerMember ? (
                      <Avatar form={forms[ownerMember.name]} seed={ownerMember.name} size="sm" />
                    ) : (
                      <Icon name="branch" size={12} />
                    )}
                    <span className="clip">{wt.branch}</span>
                    {wt.owner && <span className="graph-wt-owner">{wt.owner}</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {err ? (
          <div className="graph-empty" role="alert">
            <Icon name="warning" size={16} />
            <span className="fill">{t("readFailed", { error: errorText(err) })}</span>
            <button type="button" className="btn mini" onClick={() => setRefreshTick((n) => n + 1)}>
              {t("common:action.retry")}
            </button>
          </div>
        ) : loading && commits.length === 0 ? (
          <div className="graph-empty" role="status">
            <Icon name="stage-active" size={16} />
            <span>{t("graph.loading")}</span>
          </div>
        ) : commits.length === 0 ? (
          <div className="graph-empty">
            <Icon name="branch" size={16} />
            <span>{t("graph.empty")}</span>
          </div>
        ) : (
          <div ref={listRef} className="graph-list" style={{ height: `${virtualizer.getTotalSize()}px` }}>
            {virtualItems.map((vi) => {
              const c = commits[vi.index];
              const row = layout.rows[vi.index];
              if (!c || !row) return null;
              const authorMember = memberByLower.get(c.author.toLowerCase());
              const when = timeAgo(c.committed_at);
              const refSummary = c.refs.length
                ? ` [${c.refs.map((r) => (r.owner ? `${r.name} (${r.owner})` : r.name)).join(", ")}]`
                : "";
              const tipText = `${c.short} · ${c.author}${when ? ` · ${when}` : ""}${refSummary}\n${c.subject}`;
              const shownRefs = c.refs.slice(0, 2);
              const extraRefs = c.refs.length - shownRefs.length;
              const commitUrl = commitWebUrl(graph?.web, c.sha);

              return (
                <div
                  key={c.sha}
                  role="button"
                  tabIndex={0}
                  className={`graph-row${c.is_head ? " is-head" : ""}`}
                  style={{ transform: `translateY(${vi.start - scrollMargin}px)` }}
                  aria-current={current?.sha === c.sha ? "page" : undefined}
                  {...tip(tipText)}
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest("a")) return;
                    setOpen(c);
                  }}
                  onKeyDown={(e) => {
                    if (isContextMenuKey(e)) {
                      e.preventDefault();
                      setMenu({ commit: c, pos: anchorFromElement(e.currentTarget) });
                      return;
                    }
                    if (e.target !== e.currentTarget) return;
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
                      {commitUrl ? (
                        <a
                          className="graph-sha"
                          href={commitUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          {...tip(webUrlLabel(commitUrl))}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (inTauri) {
                              e.preventDefault();
                              void openExternalUrl(commitUrl);
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") e.stopPropagation();
                          }}
                        >
                          {c.short}
                        </a>
                      ) : (
                        <span className="graph-sha">{c.short}</span>
                      )}
                      {shownRefs.length > 0 && (
                        <span className="graph-refs">
                          {shownRefs.map((r) => {
                            const refOwner = r.owner ? memberByLower.get(r.owner.toLowerCase()) : undefined;
                            const refUrl = refWebUrl(graph?.web, r);
                            const refContent = (
                              <>
                                {refOwner ? (
                                  <Avatar form={forms[refOwner.name]} seed={refOwner.name} size="sm" />
                                ) : r.kind === "branch" || r.kind === "head" ? (
                                  <Icon name="branch" size={11} />
                                ) : null}
                                <span className="clip">{r.name}</span>
                              </>
                            );
                            if (refUrl) {
                              return (
                                <a
                                  key={`${r.kind}:${r.name}`}
                                  className="graph-ref"
                                  data-kind={r.kind}
                                  data-head={r.head ? "true" : undefined}
                                  data-owner={r.owner ? "true" : undefined}
                                  href={refUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  {...tip(webUrlLabel(refUrl))}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (inTauri) {
                                      e.preventDefault();
                                      void openExternalUrl(refUrl);
                                    }
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") e.stopPropagation();
                                  }}
                                >
                                  {refContent}
                                </a>
                              );
                            }
                            return (
                              <span
                                key={`${r.kind}:${r.name}`}
                                className="graph-ref"
                                data-kind={r.kind}
                                data-head={r.head ? "true" : undefined}
                                data-owner={r.owner ? "true" : undefined}
                              >
                                {refContent}
                              </span>
                            );
                          })}
                          {extraRefs > 0 && <span className="graph-ref">+{extraRefs}</span>}
                        </span>
                      )}
                      <span className="graph-author">
                        {authorMember && <Avatar form={forms[authorMember.name]} seed={authorMember.name} size="sm" />}
                        <span className="clip">{c.author}</span>
                      </span>
                    </span>
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {hasMore && (
          <div className="graph-foot">
            <button type="button" className="btn mini ghost" disabled={loadingMore} onClick={loadMore}>
              {loadingMore ? t("graph.loadingMore") : t("graph.loadMore")}
            </button>
          </div>
        )}
      </div>

      {menu && (
        <ContextMenu label={t("graph.actions")} items={menuItems} pos={menu.pos} onClose={() => setMenu(null)} />
      )}

      {open && (
        <Detail
          back={t("graph.title")}
          onBack={() => setOpen(null)}
          wide
          step={step}
          shows={open.sha}
          className="diff-reader"
          title={null}
          tools={
            diff ? (
              <button type="button" className="btn mini ghost" onClick={() => void navigator.clipboard.writeText(diff)}>
                <Icon name="copy" size={14} />
                {t("common:action.copy")}
              </button>
            ) : undefined
          }
        >
          <DiffView
            branch={openBranch}
            title={open.subject}
            sub={`${graph?.root_name ?? ""} · ${open.short} · ${open.author}${timeAgo(open.committed_at) ? ` · ${timeAgo(open.committed_at)}` : ""}`}
            text={diff}
            error={diffErr}
            onRetry={detail.retry}
          />
        </Detail>
      )}
    </>
  );
}
