// The commits of a repository (#card-606): the lines of its branches, what each commit did, who made it and when,
// and the branches that stand at it. A commit opens as a page; the rest is on the right click. Drawn only where it
// is in view and read a page at a time; new commits arrive by themselves.
import { useVirtualizer } from "@tanstack/react-virtual";
import { type TFunction } from "i18next";
import {
  type MouseEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { useForms } from "../../design/helpers";
import { type Api, type Graph, type GraphCommit, type GraphWorktree, type Member } from "../../lib/api";
import { timeAgo } from "../../lib/format";
import { commitWebUrl, webHostName } from "../../lib/gitWeb";
import { openExternalUrl } from "../../lib/reveal";
import { EMPTY, groupChanges, teamOf, useStore } from "../../lib/store";
import { type Action, Actions, ContextMenu } from "../../ui/Actions";
import { PaneState } from "../../ui/PaneState";
import { Select } from "../../ui/Select";
import { DiffPage } from "../changes/DiffReader";
import { type Step } from "../panel/DetailPage";
import { useLoadedDetail } from "../panel/useLoadedDetail";
import { GraphRow } from "./GraphRow";
import { layoutGraph } from "./layout";

const ROW_H = 44;
const LANE_W = 12;
const PAD_X = 6;
const MAX_DISPLAY_COLS = 6;
const PAGE_SIZE = 80;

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
  const { graph, commits, hasMore, loading, loadingMore, err, moreErr, loadMore, refresh, resetForRoot } =
    useGraphPages({ api, groupId, selectedRoot, tipKey, changesSeq });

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
  const { scrollEl, scrollMargin } = useGraphScrollMargin(listRef, commits.length > 0, graph?.root);

  const layout = useMemo(() => layoutGraph(commits), [commits]);
  const displayCols = Math.min(Math.max(layout.maxCols, 1), MAX_DISPLAY_COLS);
  const svgWidth = PAD_X * 2 + (displayCols - 1) * LANE_W;

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns non-memoizable helpers; GraphSvg is memo'd on its row data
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
  const menuItems = useMemo(
    () => (menu ? buildCommitMenu(menu.commit, graph?.web, t, showCommit) : []),
    [menu, graph?.web, t, showCommit],
  );

  // ← → in an open commit: the neighbouring commits of the graph, kept in view behind the dialog
  const step = buildCommitStep(commits, current ?? open, (i) => {
    virtualizer.scrollToIndex(i, { align: "auto" });
    setOpen(commits[i]);
  });

  const jumpToWorktree = (wt: GraphWorktree) => {
    const idx = commits.findIndex((c) => c.sha === wt.head);
    if (idx >= 0) {
      virtualizer.scrollToIndex(idx, { align: "center" });
      setOpen(commits[idx]);
      return;
    }
    const stub = worktreeStubCommit(wt);
    if (stub) setOpen(stub);
  };

  const selectRoot = (path: string) => {
    setOpen(null);
    resetForRoot();
    setSelectedRoot(path);
  };

  return (
    <>
      <div className="graph-tab">
        {graph && (
          <GraphHead graph={graph} onSelectRoot={selectRoot} onJumpWorktree={jumpToWorktree} onRefresh={refresh} />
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
              return (
                <GraphRow
                  key={c.sha}
                  commit={c}
                  row={row}
                  svgWidth={svgWidth}
                  offsetY={vi.start - scrollMargin}
                  isCurrent={current?.sha === c.sha}
                  authorMember={authorMember}
                  authorForm={authorMember ? forms[authorMember.name] : undefined}
                  onOpen={setOpen}
                  onContextMenu={openMenu}
                  onKeyboardMenu={(commit, pos) => setMenu({ commit, pos })}
                />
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

/** Where the list starts in the tab's scrolled content (the virtualizer's scrollMargin). Measured
 *  against the tab itself: offsetTop would count from the nearest positioned ancestor, above the
 *  member list and the tab bar, and put the drawn rows that far off (#809). Measured again when
 *  the header above the list changes height, and when the tab shows again after being hidden. */
function useGraphScrollMargin(listRef: RefObject<HTMLDivElement | null>, hasList: boolean, root?: string) {
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);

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
  }, [listRef, hasList, root]);

  return { scrollEl, scrollMargin };
}

function buildCommitStep(
  commits: readonly GraphCommit[],
  stepFrom: GraphCommit | null,
  goTo: (i: number) => void,
): Step | undefined {
  const openAt = stepFrom ? commits.findIndex((c) => c.sha === stepFrom.sha) : -1;
  if (openAt < 0) return undefined;
  return {
    at: openAt + 1,
    of: commits.length,
    prev: openAt > 0 ? () => goTo(openAt - 1) : undefined,
    next: openAt < commits.length - 1 ? () => goTo(openAt + 1) : undefined,
  };
}

function worktreeStubCommit(wt: GraphWorktree): GraphCommit | null {
  if (!wt.head) return null;
  const short = wt.head.slice(0, 7);
  return {
    sha: wt.head,
    short,
    parents: [],
    subject: wt.branch || short,
    author: wt.owner ?? "",
    committed_at: "",
    refs: [],
  };
}

function useGraphPages({
  api,
  groupId,
  selectedRoot,
  tipKey,
  changesSeq,
}: {
  api: Api;
  groupId: number;
  selectedRoot: string | undefined;
  tipKey: string;
  changesSeq: number;
}) {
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

  // Load page 1 whenever group, selected repo root, or live commit tips change.
  useEffect(() => {
    const gen = ++pageGen.current;
    let live = true;
    api.graph(groupId, { root: selectedRoot, limit: PAGE_SIZE }).then(
      (res) => {
        if (!live) return;
        setErr(null);
        setMoreErr(null);
        setLoadingMore(false);
        setGraph(res);
        setCommits(res.commits);
        setHasMore(res.has_more);
        setNextBefore(res.next_before);
        setLoading(false);
      },
      (e) => {
        if (!live) return;
        setMoreErr(null);
        setLoadingMore(false);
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

  const refresh = () => {
    setErr(null);
    setMoreErr(null);
    setLoadingMore(false);
    setRefreshTick((n) => n + 1);
  };

  const resetForRoot = () => {
    setCommits([]);
    setHasMore(false);
    setNextBefore(null);
    setErr(null);
    setMoreErr(null);
    setLoadingMore(false);
    setLoading(true);
  };

  return { graph, commits, hasMore, loading, loadingMore, err, moreErr, loadMore, refresh, resetForRoot };
}

function buildCommitMenu(
  commit: GraphCommit,
  web: Graph["web"] | undefined,
  t: TFunction<["changes", "common"]>,
  showCommit: (c: GraphCommit) => void,
): Action[] {
  const commitUrl = commitWebUrl(web, commit.sha);
  return [
    {
      id: "diff",
      label: t("graph.openDiff"),
      icon: "diff",
      onSelect: () => showCommit(commit),
    },
    {
      id: "copy-short",
      label: t("graph.copyShort"),
      icon: "copy",
      meta: commit.short,
      separatorBefore: true,
      onSelect: () => void navigator.clipboard.writeText(commit.short),
    },
    {
      id: "copy-full",
      label: t("graph.copyFull"),
      icon: "copy",
      onSelect: () => void navigator.clipboard.writeText(commit.sha),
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
}

function GraphHead({
  graph,
  onSelectRoot,
  onJumpWorktree,
  onRefresh,
}: {
  graph: Graph;
  onSelectRoot: (path: string) => void;
  onJumpWorktree: (wt: GraphWorktree) => void;
  onRefresh: () => void;
}) {
  const { t } = useTranslation("changes");
  const linkedWorktrees = useMemo(() => {
    if (graph.worktrees.length <= 1) return EMPTY;
    // Member-owned worktrees first, then current HEAD, then remaining worktrees.
    return [...graph.worktrees].sort((a, b) => {
      const aScore = a.owner ? 0 : a.branch === graph.head ? 1 : 2;
      const bScore = b.owner ? 0 : b.branch === graph.head ? 1 : 2;
      return aScore - bScore;
    });
  }, [graph]);

  const headItems: Action[] = [
    ...linkedWorktrees.map((wt) => ({
      id: wt.path,
      label: wt.branch,
      icon: "branch",
      meta: wt.owner ?? undefined,
      onSelect: () => onJumpWorktree(wt),
    })),
    {
      id: "refresh",
      label: t("graph.refresh"),
      icon: "retry",
      separatorBefore: linkedWorktrees.length > 0,
      onSelect: onRefresh,
    },
  ];

  return (
    <div className="graph-head">
      <div className="graph-head-row">
        {graph.roots.length > 1 ? (
          <div className="graph-repo-select">
            <Select
              label={t("graph.repo")}
              value={graph.root}
              onChange={onSelectRoot}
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
