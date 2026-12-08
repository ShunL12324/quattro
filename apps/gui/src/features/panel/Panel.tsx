// Side panel: the members and the decisions waiting on the boss (always in view), then four tabs —
// 任务, 改动, 文件, 群设置 — which hold what used to be the board, the changes sheet and the settings.
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Avatar, BusyBadge, Flag, Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { type Card, type Member, type Message } from "../../lib/api";
import { activityLabel, hhmm, roleLabel } from "../../lib/format";
import { actions, EMPTY, groupChanges, type PanelTab, useStore } from "../../lib/store";
import { Seg } from "../../ui/Seg";
import { ChangesTab } from "../changes/ChangesTab";
import { MarkdownBody } from "../chat/Markdown";
import { FilesTab } from "../files/FilesTab";
import { Recruit } from "../members/Recruit";
import { TasksTab } from "../tasks/TasksTab";
import { GroupSettings } from "./GroupSettings";

/** Scrolls the conversation to a message; false when it is not loaded (older than the chat shows). */
function jumpTo(id: number): boolean {
  const target = document.getElementById(`m${id}`);
  if (!target) return false;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  target.classList.remove("flash");
  void target.offsetWidth; // restart the animation
  target.classList.add("flash");
  return true;
}

/** The tabs; each is named by `panel:tabs.<value>`. */
const TABS: { value: PanelTab; icon: string }[] = [
  { value: "tasks", icon: "tasks" },
  { value: "changes", icon: "branch" },
  { value: "files", icon: "folder" },
  { value: "settings", icon: "dial" },
];

export function Panel({ groupId }: { groupId: number }) {
  const { t } = useTranslation(["panel", "common"]);
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const forms = useForms(members);
  const waiting = useStore((s) => s.asks[groupId] ?? EMPTY) as Message[];
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const hasChanges = useStore((s) => !!groupChanges(s, groupId)?.roots.length);
  const selected = useStore((s) => s.panelTab);
  const tab = selected === "changes" && !hasChanges ? "tasks" : selected;
  const changesSeq = useStore((s) => s.changesSeq);
  const [adding, setAdding] = useState(false);
  // a decision shown in full here (its message is older than the loaded chat)
  const [full, setFull] = useState<number | null>(null);
  const open = (id: number) => {
    if (!jumpTo(id)) setFull((f) => (f === id ? null : id));
  };
  const names = useMemo(() => new Set(Object.keys(forms)), [forms]);
  const working = members.filter((m) => m.status === "working").length;
  const arrived = useStore((s) => s.arrived);
  return (
    <aside className="panel">
      <div className="panel-top">
        <div className="panel-head">
          <Icon name="team" size={16} />
          <h2>{t("members.title")}</h2>
          <span className="grow" />
          <span className="panel-count">
            {t("members.count", { count: members.length })}
            {working > 0 && ` · ${t("members.working", { count: working })}`}
          </span>
        </div>
        <div className="member-grid">
          {members.map((m) => (
            <button
              className={`mg ${arrived === m.id ? "mg--arrived" : ""}`}
              key={m.id}
              title={`${m.name} · ${roleLabel(m)}${m.status === "working" ? ` · ${activityLabel(m.activity)}` : ""}`}
              onClick={() => actions.setView("member", m.name)}
            >
              <span className="mg-av">
                <Avatar form={forms[m.name]} size="lg" typing={m.status === "working"} />
                {m.status === "working" && <BusyBadge />}
              </span>
              <span className="mg-name">
                <span className="mg-txt">{m.name}</span>
                {m.status === "error" && <span className="err-dot" title={t("members.errorDot")} />}
              </span>
            </button>
          ))}
          <button className="mg mg--add" title={t("members.addTitle")} onClick={() => setAdding(true)}>
            <span className="mg-plus">
              <Icon name="plus" size={16} />
            </span>
            <span className="mg-name">{t("members.add")}</span>
          </button>
        </div>
        {waiting.length > 0 && (
          <div className="needs-list" aria-label={t("common:flag.needs")}>
            {waiting.map((m) => (
              // the card jumps to the question in the conversation; the button answers it
              <div
                className={`needs needs--jump ${full === m.id ? "is-full" : ""}`}
                key={m.id}
                role="button"
                tabIndex={0}
                title={t("needs.jump")}
                onClick={(e) => {
                  if (!(e.target as HTMLElement).closest("button, a")) open(m.id);
                }}
                onKeyDown={(e) => {
                  if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    open(m.id);
                  }
                }}
              >
                <div className="needs-q">
                  <div className="from">
                    <Flag kind="needs" />
                    <span>
                      {m.sender} · {hhmm(m.created_at)}
                    </span>
                  </div>
                  <div className="needs-text">
                    <MarkdownBody text={m.text} names={names} cards={cards} />
                  </div>
                </div>
                <div className="needs-actions">
                  <button className="btn btn--sm btn--primary" onClick={() => actions.reply(groupId, m.id)}>
                    <Icon name="reply" size={14} />
                    {t("needs.reply", { name: m.sender })}
                  </button>
                  <span className="needs-hint">{t("needs.hint")}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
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
        {tab === "settings" && (
          <div className="ptab-body">
            <GroupSettings groupId={groupId} />
          </div>
        )}
      </div>
      {adding && <Recruit groupId={groupId} onClose={() => setAdding(false)} />}
    </aside>
  );
}
