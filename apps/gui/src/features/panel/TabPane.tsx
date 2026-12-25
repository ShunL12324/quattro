// One of the project's pages (tasks, changes, commits, files, knowledge, settings) in its own scroller: a tab of
// the side panel (Panel.tsx), or with the new look a page in the place of the chat (ProjectPlaces.tsx).
import { memo, useEffect, useLayoutEffect, useRef } from "react";

import { type PanelTab } from "../../lib/store";
import { ChangesList } from "../changes/ChangesList";
import { FilesTab } from "../files/FilesTab";
import { GraphTab } from "../graph/GraphTab";
import { LibraryTab } from "../library/LibraryTab";
import { TasksTab } from "../tasks/TasksTab";
import { GroupSettings } from "./GroupSettings";

/** One tab in its own scroller; its edges fade only where there is more to scroll to. Memoized, so a
 *  switch renders no tab again (`seq`: the 改动 list's reopen count, which starts it afresh). */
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
  const body = useRef<HTMLDivElement>(null);
  const scroll = useRef({ top: 0, left: 0 });
  const prevSeq = useRef(seq);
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
  }, [seq]);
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
    <div ref={body} className="panel-tab" role="tabpanel" aria-label={label} onScroll={onScroll}>
      {tab === "tasks" && <TasksTab groupId={groupId} />}
      {tab === "changes" && <ChangesList key={seq} groupId={groupId} />}
      {tab === "graph" && <GraphTab groupId={groupId} />}
      {tab === "files" && <FilesTab groupId={groupId} />}
      {tab === "library" && <LibraryTab groupId={groupId} />}
      {tab === "settings" && (
        <div className="ptab-body">
          <GroupSettings groupId={groupId} />
        </div>
      )}
    </div>
  );
});
