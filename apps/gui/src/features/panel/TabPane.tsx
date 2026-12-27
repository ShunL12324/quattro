// What scrolls on its own in the side panel (Panel.tsx): the tasks, and the project's tabs (changes, commits, files,
// knowledge, settings).
import { memo, type ReactNode, useEffect, useLayoutEffect, useRef } from "react";

import { type PanelTab } from "../../lib/model/navigation";
import { useStore } from "../../lib/store";
import { ChangesList } from "../changes/ChangesList";
import { FilesTab } from "../files/FilesTab";
import { GraphTab } from "../graph/GraphTab";
import { LibraryTab } from "../library/LibraryTab";
import { GroupSettings } from "./GroupSettings";

interface TabPaneContentProps {
  groupId: number;
  seq: number;
}

const TAB_RENDERERS: Record<PanelTab, (props: TabPaneContentProps) => ReactNode> = {
  changes: ({ groupId, seq }) => <ChangesList key={seq} groupId={groupId} />,
  graph: ({ groupId }) => <GraphTab groupId={groupId} />,
  files: ({ groupId }) => <FilesTab groupId={groupId} />,
  library: ({ groupId }) => <LibraryTab groupId={groupId} />,
  settings: ({ groupId }) => (
    <div className="ptab-body">
      <GroupSettings groupId={groupId} />
    </div>
  ),
};

/** One of the project's tabs. Memoized, so a switch renders no tab again (`seq`: the changes' reopen count, which
 *  starts the list afresh). */
export const TabPane = memo(function TabPane({
  tab,
  label,
  groupId,
  seq,
}: {
  tab: PanelTab;
  label: string;
  groupId: number;
  seq: number;
}) {
  return (
    <Pane label={label} role="tabpanel" seq={seq}>
      {TAB_RENDERERS[tab]({ groupId, seq })}
    </Pane>
  );
});

/** A scroller that keeps its place while it is hidden; its edges fade only where there is more to scroll to. */
export function Pane({
  label,
  role = "group",
  seq = 0,
  children,
}: {
  label: string;
  role?: string;
  seq?: number;
  children: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const scroll = useRef({ top: 0, left: 0 });
  const prevSeq = useRef(seq);
  const panelOpen = useStore((s) => s.panelOpen);
  const edges = () => {
    const el = body.current;
    if (!el) return;
    el.classList.toggle("scrolled", el.scrollTop > 1);
    el.classList.toggle("more", el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  };
  const onScroll = () => {
    const el = body.current;
    if (el && (el.clientHeight > 0 || el.clientWidth > 0)) {
      scroll.current = { top: el.scrollTop, left: el.scrollLeft };
    }
    edges();
  };
  // Activity hides inactive tabs with display:none (which resets scrollTop to 0 in Chromium) and
  // disconnects/reconnects layout effects on hide/show, so restore the saved scroll here (#561).
  // The folded panel is display:none too: the same as it opens, in the commit that shows it.
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    if (prevSeq.current !== seq) {
      prevSeq.current = seq;
      scroll.current = { top: 0, left: 0 };
    }
    el.scrollTop = scroll.current.top;
    el.scrollLeft = scroll.current.left;
    edges();
    return () => {
      if (el.clientHeight > 0 || el.clientWidth > 0) {
        scroll.current = { top: el.scrollTop, left: el.scrollLeft };
      }
    };
  }, [seq, panelOpen]);
  // (runs again each time the tab shows: Activity pauses effects while it is hidden)
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const watch = new ResizeObserver(edges);
    const parts = () => {
      for (const part of el.children) watch.observe(part);
    };
    watch.observe(el);
    parts();
    // a tab swaps its content (the board and a card's detail): watch the new one too
    const swaps = new MutationObserver(parts);
    swaps.observe(el, { childList: true });
    return () => {
      watch.disconnect();
      swaps.disconnect();
    };
  }, []);
  return (
    <div ref={body} className="panel-tab" role={role} aria-label={label} onScroll={onScroll}>
      {children}
    </div>
  );
}
