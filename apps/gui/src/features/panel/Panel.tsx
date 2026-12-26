// Side panel. Its upper half follows the open thread: the office (or the list of the members) and the tasks. Its
// lower half is the project's, the same in all its threads: a switch of the thread draws nothing there again.
// Every tab stays rendered (React's Activity hides the others and pauses their effects), so a switch
// only shows what is already there: the same folder, scroll and open detail as when it was left;
// a tab's data is read again in the background when it shows.
import { Activity, memo, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useForms } from "../../design/helpers";
import { animate } from "../../design/motion";
import { type Member } from "../../lib/api";
import { actions, ChatGroup, EMPTY, groupChanges, type PanelTab, useStore } from "../../lib/store";
import { Seg } from "../../ui/Seg";
import { Recruit } from "../members/Recruit";
import { OfficeBand, OfficeCounts } from "../office/band/OfficeBand";
import { TeamHead, type TeamView } from "./heads";
import { MemberList } from "./MemberList";
import { PanelSplit } from "./PanelSplit";
import { TabPane } from "./TabPane";

/** The tabs, by their words alone (`panel:tabs.<value>`); the open one is underlined. */
const TABS: PanelTab[] = ["changes", "graph", "files", "library", "settings"];

/** `tasks`: the open thread's (App keeps those of the last threads). */
export function Panel({ project, active, tasks }: { project: number; active: number; tasks: ReactNode }) {
  const folded = useStore((s) => s.tabsFolded);
  const panel = useRef<HTMLElement>(null);
  const was = useRef<{ folded: boolean; top: number } | null>(null);
  // the tabs glide to their new place: laid out once, then only moved
  useLayoutEffect(() => {
    const list = panel.current!.querySelector<HTMLElement>(".work-list")!;
    const before = was.current;
    if (before && before.folded !== folded)
      animate(
        list,
        [{ transform: `translateY(${before.top - list.offsetTop}px)` }, { transform: "none" }],
        "shift",
        "flow",
      );
    return () => void (was.current = { folded, top: list.offsetTop });
  }, [folded]);
  return (
    <aside ref={panel} className="panel" data-folded={folded || undefined} data-tauri-drag-region>
      <Team project={project} active={active} />
      {tasks}
      {!folded && <PanelSplit />}
      <WorkList project={project} />
    </aside>
  );
}

const VIEW = "quattro.teamView";
const FOLDED = "quattro.teamFolded";

/** The office, or the same people as a list. */
function Team({ project, active }: { project: number; active: number }) {
  const members = useStore((s) => s.members[active] ?? EMPTY) as Member[];
  const forms = useForms(members);
  const [view, setView] = useState<TeamView>(() => (localStorage.getItem(VIEW) === "list" ? "list" : "office"));
  const [folded, setFolded] = useState(() => localStorage.getItem(FOLDED) === "1");
  const [adding, setAdding] = useState(false);
  const show = (next: TeamView) => {
    localStorage.setItem(VIEW, next);
    setView(next);
  };
  const fold = () => {
    localStorage.setItem(FOLDED, folded ? "0" : "1");
    setFolded(!folded);
  };
  return (
    <section className="team-surface">
      <TeamHead
        view={view}
        onView={show}
        folded={folded}
        onFold={fold}
        onAdd={() => setAdding(true)}
        people={members}
        counts={<OfficeCounts project={project} active={active} />}
      />
      {!folded && (
        <div className="team-body">
          {view === "office" ? (
            <OfficeBand project={project} active={active} />
          ) : (
            <MemberList key={active} groupId={active} members={members} forms={forms} />
          )}
        </div>
      )}
      {adding && <Recruit groupId={active} onClose={() => setAdding(false)} />}
    </section>
  );
}

/** The project's tabs and their content. (memoized: nothing here is the thread's) */
const WorkList = memo(function WorkList({ project }: { project: number }) {
  const { t } = useTranslation("panel");
  const hasChanges = useStore((s) => !!groupChanges(s, project)?.roots.length);
  const selected = useStore((s) => s.panelTab);
  const folded = useStore((s) => s.tabsFolded);
  const changesSeq = useStore((s) => s.changesSeq);
  const shown = TABS.filter((v) => hasChanges || (v !== "changes" && v !== "graph"));
  const tab = shown.includes(selected) ? selected : shown[0];
  return (
    <ChatGroup value={project}>
      <section className="work-list">
        <Seg
          fill
          className="panel-tabs"
          label={t("tabs.label")}
          value={folded ? null : tab}
          onChange={actions.showTab}
          // the open one again folds them to their row; there none is open, and any opens them
          onAgain={() => actions.foldTabs(true)}
          options={shown.map((v) => {
            const label = t(`tabs.${v}`);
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
          <Activity key={v} mode={v === tab && !folded ? "visible" : "hidden"}>
            <TabPane tab={v} label={t(`tabs.${v}`)} groupId={project} seq={v === "changes" ? changesSeq : 0} />
          </Activity>
        ))}
      </section>
    </ChatGroup>
  );
});
