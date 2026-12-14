// Side panel: the members on top (MemberList.tsx); below, five
// tabs — 任务, 改动, 文件, 资料, 群设置 — each scrolling on its own. Decisions waiting on the boss
// are not here: the pin beside the group title and the card in the conversation hold them.
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useForms } from "../../design/helpers";
import { type Member } from "../../lib/api";
import { actions, EMPTY, groupChanges, type PanelTab, useStore } from "../../lib/store";
import { Seg } from "../../ui/Seg";
import { ChangesTab } from "../changes/ChangesTab";
import { FilesTab } from "../files/FilesTab";
import { LibraryTab } from "../library/LibraryTab";
import { Recruit } from "../members/Recruit";
import { TasksTab } from "../tasks/TasksTab";
import { GroupSettings } from "./GroupSettings";
import { MemberList } from "./MemberList";

/** The tabs, by their words alone (`panel:tabs.<value>`); the open one is underlined. */
const TABS: PanelTab[] = ["tasks", "changes", "files", "library", "settings"];

export function Panel({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["panel", "common"]);
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const forms = useForms(members);
  const hasChanges = useStore((s) => !!groupChanges(s, groupId)?.roots.length);
  const selected = useStore((s) => s.panelTab);
  const tab = selected === "changes" && !hasChanges ? "tasks" : selected;
  const changesSeq = useStore((s) => s.changesSeq);
  const [adding, setAdding] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  // the tab's edges fade only where there is more to scroll to
  const edges = () => {
    const el = body.current;
    if (!el) return;
    el.classList.toggle("scrolled", el.scrollTop > 1);
    el.classList.toggle("more", el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  };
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
  }, [tab, groupId]);
  return (
    <aside className="panel">
      <section className="team-surface">
        <MemberList groupId={groupId} members={members} forms={forms} onAdd={() => setAdding(true)} />
      </section>
      <section className="work-list">
        <Seg
          fill
          className="panel-tabs"
          label={t("tabs.label")}
          value={tab}
          onChange={(v) => actions.showTab(v)}
          options={TABS.filter((v) => v !== "changes" || hasChanges).map((v) => {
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
        <div ref={body} className="panel-tab" role="tabpanel" aria-label={t(`tabs.${tab}`)} onScroll={edges}>
          {tab === "tasks" && <TasksTab groupId={groupId} />}
          {tab === "changes" && <ChangesTab key={`${groupId}:${changesSeq}`} groupId={groupId} />}
          {tab === "files" && <FilesTab groupId={groupId} />}
          {tab === "library" && <LibraryTab groupId={groupId} />}
          {tab === "settings" && (
            <div className="ptab-body">
              <GroupSettings groupId={groupId} />
            </div>
          )}
        </div>
      </section>
      {adding && <Recruit groupId={groupId} onClose={() => setAdding(false)} />}
    </aside>
  );
}
