// One of the project's pages (commits, files, knowledge, settings) in its own scroller (ProjectPlaces.tsx).
import { memo, useEffect, useLayoutEffect, useRef } from "react";

import { type Place } from "../../lib/store";
import { FilesTab } from "../files/FilesTab";
import { GraphTab } from "../graph/GraphTab";
import { LibraryTab } from "../library/LibraryTab";
import { GroupSettings } from "./GroupSettings";

/** Its edges fade only where there is more to scroll to. Memoized, so a switch renders no page again. */
export const TabPane = memo(function TabPane({ tab, label, groupId }: { tab: Place; label: string; groupId: number }) {
  const body = useRef<HTMLDivElement>(null);
  const scroll = useRef({ top: 0, left: 0 });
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
    el.scrollTop = scroll.current.top;
    el.scrollLeft = scroll.current.left;
    edges();
    return () => {
      if (el.clientHeight > 0 || el.clientWidth > 0) {
        scroll.current = { top: el.scrollTop, left: el.scrollLeft };
      }
    };
  }, []);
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
    // a page swaps its content (a folder and a file): watch the new one too
    const swaps = new MutationObserver(parts);
    swaps.observe(el, { childList: true });
    return () => {
      watch.disconnect();
      swaps.disconnect();
    };
  }, []);
  return (
    <div ref={body} className="panel-tab" role="tabpanel" aria-label={label} onScroll={onScroll}>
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
