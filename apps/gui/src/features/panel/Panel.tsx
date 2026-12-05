// Side panel: members, the decisions waiting on the boss, and the group's settings.
import { useMemo, useState } from "react";

import { Avatar, Flag, Icon, WorkDot } from "../../design";
import { formsFor } from "../../design/helpers";
import { type Card, type Member, type Message } from "../../lib/api";
import { activityLabel, hhmm } from "../../lib/format";
import { actions, EMPTY, useStore } from "../../lib/store";
import { MarkdownBody } from "../chat/Markdown";
import { Recruit } from "../members/Recruit";
import { GroupSettings } from "./GroupSettings";
/** Scrolls the conversation to a message and flashes it. */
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

export function Panel({ groupId }: { groupId: number }) {
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const forms = useMemo(() => formsFor(members), [members]);
  const waiting = useStore((s) => s.asks[groupId] ?? EMPTY) as Message[];
  const [adding, setAdding] = useState(false);
  // a decision shown in full here (its message is older than the loaded chat)
  const [full, setFull] = useState<number | null>(null);
  const open = (id: number) => {
    if (!jumpTo(id)) setFull((f) => (f === id ? null : id));
  };
  const settingsOpen = useStore((s) => s.settingsOpen);
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const names = useMemo(() => new Set(members.map((m) => m.name)), [members]);
  return (
    <aside className="panel">
      <div className="panel-head">
        <Icon name="team" size={16} />
        <h2>成员</h2>
        <span className="panel-count">{members.length}</span>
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
      <div className="panel-scroll">
        <div className="panel-head panel-head--tasks">
          <Icon name="at" size={16} />
          <h2>待你决定</h2>
          <span className="panel-count">{waiting.length}</span>
        </div>
        <div className="panel-body">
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
          {!waiting.length && (
            <div className="panel-quiet">
              <Icon name="check" size={14} />
              没有需要你决定的事
            </div>
          )}
        </div>
        <button
          className="panel-head panel-head--set panel-fold"
          id="group-settings"
          aria-expanded={settingsOpen}
          onClick={() => actions.toggleSettings()}
        >
          <Icon name="dial" size={16} />
          <h2>群设置</h2>
          <span className="grow" />
          <Icon name={settingsOpen ? "chevron-down" : "chevron-right"} size={14} />
        </button>
        {settingsOpen && <GroupSettings groupId={groupId} />}
      </div>
      {adding && <Recruit groupId={groupId} onClose={() => setAdding(false)} />}
    </aside>
  );
}
