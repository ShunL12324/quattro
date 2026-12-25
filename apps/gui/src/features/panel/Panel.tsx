// Side panel: the members on top (MemberList.tsx), their height set by the divider (PanelSplit.tsx); below, the
// tabs, each scrolling on its own. Picking a tab folds the members away, so that it has the
// panel's height. Decisions waiting on the boss are not here: the pin beside the group title and the card in the conversation hold them.
// Every tab stays rendered (React's Activity hides the others and pauses their effects), so a switch
// only shows what is already there: the same folder, scroll and open detail as when it was left;
// a tab's data is read again in the background when it shows.
import { Activity, memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useForms } from "../../design/helpers";
import { animate } from "../../design/motion";
import { type Member } from "../../lib/api";
import { actions, EMPTY, groupChanges, type PanelTab, useStore } from "../../lib/store";
import { mainOf, threadTasks } from "../../lib/threads";
import { Seg } from "../../ui/Seg";
import { ChangesList } from "../changes/ChangesList";
import { FilesTab } from "../files/FilesTab";
import { GraphTab } from "../graph/GraphTab";
import { LibraryTab } from "../library/LibraryTab";
import { Recruit } from "../members/Recruit";
import { TasksTab } from "../tasks/TasksTab";
import { GroupSettings } from "./GroupSettings";
import { MemberList } from "./MemberList";
import { PanelSplit } from "./PanelSplit";

/** The tabs, by their words alone (`panel:tabs.<value>`); the open one is underlined. */
const TABS: PanelTab[] = ["tasks", "changes", "graph", "files", "library", "settings"];

export function Panel({ groupId }: { groupId: number }) {
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const forms = useForms(members);
  const [adding, setAdding] = useState(false);
  const folded = useStore((s) => s.teamFolded);
  const panel = useRef<HTMLElement>(null);
  const top = () => panel.current!.querySelector(".work-list")!.getBoundingClientRect().top;
  const from = useRef<number | null>(null);
  const fold = (v: boolean) => {
    if (v === folded) return;
    from.current = top();
    actions.foldTeam(v);
  };
  // the tabs glide to their new place: laid out once, then only moved
  useLayoutEffect(() => {
    if (from.current === null) return;
    const way = from.current - top();
    from.current = null;
    animate(
      panel.current!.querySelector(".work-list")!,
      [{ transform: `translateY(${way}px)` }, { transform: "none" }],
      "shift",
      "flow",
    );
  }, [folded]);
  return (
    <aside ref={panel} className="panel" data-folded={folded || undefined} data-tauri-drag-region>
      <section className="team-surface">
        <MemberList
          groupId={groupId}
          members={members}
          forms={forms}
          folded={folded}
          onFold={() => fold(!folded)}
          onAdd={() => setAdding(true)}
        />
      </section>
      {!folded && <PanelSplit />}
      <WorkList groupId={groupId} onPick={(again) => fold(!again || !folded)} />
      {adding && <Recruit groupId={groupId} onClose={() => setAdding(false)} />}
    </aside>
  );
}

/** The tabs and their content; a switch renders only this, not the members above. */
function WorkList({ groupId, onPick }: { groupId: number; onPick: (again: boolean) => void }) {
  const { t } = useTranslation("panel");
  const hasChanges = useStore((s) => !!groupChanges(s, groupId)?.roots.length);
  // the tasks are the open thread's; the folder and the library are the project's, the same in all of them
  const project = useStore((s) => mainOf(s.groups, groupId));
  const selected = useStore((s) => s.panelTab);
  // where the thread is the task, its cards are its steps
  const steps = useStore((s) => threadTasks(s.groups, groupId) && project !== groupId);
  const name = (v: PanelTab) => t(v === "tasks" && steps ? "tabs.steps" : `tabs.${v}`);
  const changesSeq = useStore((s) => s.changesSeq);
  // (the front desk has none of its own, but for the open ones from before)
  const desk = useStore(
    (s) =>
      threadTasks(s.groups, groupId) &&
      project === groupId &&
      !(s.cards[groupId] ?? []).some((c) => c.status !== "done"),
  );
  const shown = TABS.filter((v) => (v === "changes" || v === "graph" ? hasChanges : v !== "tasks" || !desk));
  const tab = shown.includes(selected) ? selected : shown[0];
  return (
    <section className="work-list">
      <Seg
        fill
        className="panel-tabs"
        label={t("tabs.label")}
        value={tab}
        // a tab takes the panel's height; the open one again gives it back to the team
        onChange={(v) => {
          onPick(false);
          actions.showTab(v);
        }}
        onAgain={() => onPick(true)}
        options={shown.map((v) => {
          const label = name(v);
          return {
            value: v,
            label: (
              <span className="panel-tab-label" data-label={label}>
                {label}
              </span>
            ),
          };
        })}
      />
      {shown.map((v) => (
        <Activity key={v} mode={v === tab ? "visible" : "hidden"}>
          <TabPane
            tab={v}
            label={name(v)}
            groupId={v === "tasks" || v === "settings" ? groupId : project}
            seq={v === "changes" ? changesSeq : 0}
          />
        </Activity>
      ))}
    </section>
  );
}

/** One tab in its own scroller; its edges fade only where there is more to scroll to. Memoized, so a
 *  switch renders no tab again (`seq`: the 改动 list's reopen count, which starts it afresh). */
const TabPane = memo(function TabPane({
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
