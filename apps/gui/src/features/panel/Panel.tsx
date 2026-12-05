// Side panel: the members and the decisions waiting on the boss (always in view), then four tabs —
// 任务, 改动, 文件, 群设置 — which hold what used to be the board, the changes sheet and the settings.
import { useMemo, useState } from "react";

import { Avatar, Flag, Icon, WorkDot } from "../../design";
import { useForms } from "../../design/helpers";
import { type Card, type Member, type Message } from "../../lib/api";
import { activityLabel, hhmm } from "../../lib/format";
import { actions, EMPTY, type PanelTab, useStore } from "../../lib/store";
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

const TABS: { value: PanelTab; icon: string; label: string }[] = [
  { value: "tasks", icon: "tasks", label: "任务" },
  { value: "changes", icon: "branch", label: "改动" },
  { value: "files", icon: "folder", label: "文件" },
  { value: "settings", icon: "dial", label: "群设置" },
];

export function Panel({ groupId }: { groupId: number }) {
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const forms = useForms(members);
  const waiting = useStore((s) => s.asks[groupId] ?? EMPTY) as Message[];
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const tab = useStore((s) => s.panelTab);
  const changesSeq = useStore((s) => s.changesSeq);
  const [adding, setAdding] = useState(false);
  // a decision shown in full here (its message is older than the loaded chat)
  const [full, setFull] = useState<number | null>(null);
  const open = (id: number) => {
    if (!jumpTo(id)) setFull((f) => (f === id ? null : id));
  };
  const names = useMemo(() => new Set(Object.keys(forms)), [forms]);
  const working = members.filter((m) => m.status === "working").length;
  return (
    <aside className="panel">
      <div className="panel-top">
        <div className="panel-head">
          <Icon name="team" size={16} />
          <h2>成员</h2>
          <span className="grow" />
          <span className="panel-count">
            {members.length} 位{working > 0 ? ` · ${working} 位工作中` : ""}
          </span>
        </div>
        <div className="member-grid">
          {members.map((m) => (
            <button
              className="mg"
              key={m.id}
              title={`${m.name} · ${m.role || (m.is_lead ? "负责人" : "")}${m.status === "working" ? ` · ${activityLabel(m.activity)}` : ""}`}
              onClick={() => actions.setView("member", m.name)}
            >
              <Avatar form={forms[m.name]} size="lg" typing={m.status === "working"} />
              <span className="mg-name">
                <span className="mg-txt">{m.name}</span>
                {m.status === "working" && <WorkDot />}
                {m.status === "error" && <span className="err-dot" title="上一轮出错，点开查看" />}
              </span>
            </button>
          ))}
          <button className="mg mg--add" title="手动添加成员（通常由 lead 按需招募）" onClick={() => setAdding(true)}>
            <span className="mg-plus">
              <Icon name="plus" size={16} />
            </span>
            <span className="mg-name">添加</span>
          </button>
        </div>
        {waiting.length > 0 && (
          <div className="needs-list" aria-label="待你决定">
            {waiting.map((m) => (
              // the card jumps to the question in the conversation; the button answers it
              <div
                className={`needs needs--jump ${full === m.id ? "is-full" : ""}`}
                key={m.id}
                role="button"
                tabIndex={0}
                title="跳到对话里的这条"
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
                    回复 {m.sender}
                  </button>
                  <span className="needs-hint">或直接发消息回答</span>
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
          onChange={(t) => actions.showTab(t)}
          options={TABS.map((t) => ({
            value: t.value,
            label: (
              <>
                <Icon name={t.icon} size={14} />
                {t.label}
              </>
            ),
          }))}
        />
      </div>
      <div className="panel-tab" role="tabpanel" aria-label={TABS.find((t) => t.value === tab)?.label}>
        {tab === "tasks" && <TasksTab groupId={groupId} />}
        {tab === "changes" && <ChangesTab key={changesSeq} groupId={groupId} />}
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
