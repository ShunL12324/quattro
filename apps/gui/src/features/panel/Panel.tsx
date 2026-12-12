// Side panel, as design/ composes it: two cards. The members on top (MemberList.tsx); below, five
// tabs — 任务, 改动, 文件, 资料, 群设置 — each scrolling on its own. Decisions waiting on the boss
// are not here: the pin beside the group title and the card in the conversation hold them.
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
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

/** The tabs; each is named by `panel:tabs.<value>`. */
const TABS: { value: PanelTab; icon: string }[] = [
  { value: "tasks", icon: "tasks" },
  { value: "changes", icon: "branch" },
  { value: "files", icon: "folder" },
  { value: "library", icon: "library" },
  { value: "settings", icon: "dial" },
];

export function Panel({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["panel", "common"]);
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const forms = useForms(members);
  const hasChanges = useStore((s) => !!groupChanges(s, groupId)?.roots.length);
  const selected = useStore((s) => s.panelTab);
  const tab = selected === "changes" && !hasChanges ? "tasks" : selected;
  const changesSeq = useStore((s) => s.changesSeq);
  const [adding, setAdding] = useState(false);
  return (
    <aside className="panel">
      <section className="team-surface">
        <MemberList groupId={groupId} members={members} forms={forms} onAdd={() => setAdding(true)} />
      </section>
      <section className="work-list">
        <div className="panel-tabs">
          <Seg
            fill
            small
            value={tab}
            onChange={(v) => actions.showTab(v)}
            options={TABS.filter((tab) => tab.value !== "changes" || hasChanges).map((tab) => ({
              value: tab.value,
              label: (
                <>
                  <Icon name={tab.icon} size={14} />
                  <span className="panel-tab-label">{t(`tabs.${tab.value}`)}</span>
                </>
              ),
            }))}
          />
        </div>
        <div className="panel-tab" role="tabpanel" aria-label={t(`tabs.${tab}`)}>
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
