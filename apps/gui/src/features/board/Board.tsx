// Task board: three stage columns, cards show only their flags.
import { useMemo } from "react";

import { Avatar, Flag, Icon, WorkDot } from "../../design";
import { formsFor, STAGES } from "../../design/helpers";
import { type Card, type Member, STATUSES } from "../../lib/api";
import { activityLabel } from "../../lib/format";
import { actions, EMPTY, useStore } from "../../lib/store";
import { EmptyStage } from "./EmptyStage";
function CardTile({ c, forms, activity }: { c: Card; forms: Record<string, string>; activity?: string }) {
  // the owner is running right now (its current step, as on its tile in the side panel)
  const running = activity !== undefined;
  return (
    <button className="card" onClick={() => actions.openCard(c.id)}>
      <span className="task-head">
        <span className="task-title">{c.title}</span>
        <span className="task-id">#{c.id}</span>
      </span>
      {c.flags.length > 0 && (
        <span className="task-state">
          <span className="task-flags">
            {c.flags.map((f) => (
              <Flag key={f} kind={f} />
            ))}
          </span>
        </span>
      )}
      <span className="task-meta">
        {c.assignee ? (
          <span className="owner">
            <Avatar form={forms[c.assignee]} seed={`${c.group_id}:${c.assignee}`} size="sm" typing={running} />
            <span className="owner-txt">{c.assignee}</span>
            {running && (
              <span className="owner-act" title={activity || undefined}>
                <WorkDot />
                {activityLabel(activity)}
              </span>
            )}
            {!(c.assignee in forms) && (
              <span className="left-tag" title={`${c.assignee} 已离开群`}>
                （已离群）
              </span>
            )}
          </span>
        ) : (
          <span className="t4">未分派</span>
        )}
      </span>
    </button>
  );
}

export function Board({ groupId }: { groupId: number }) {
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const forms = useMemo(() => formsFor(members), [members]);
  const busy = useMemo(
    () => new Map(members.filter((m) => m.status === "working").map((m) => [m.name, m.activity])),
    [members],
  );
  return (
    // a click on empty board space closes the task peek; cards swap it
    <div
      className="board"
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest("button, a")) actions.openCard(null);
      }}
    >
      {STATUSES.map((st, i) => {
        const col = cards.filter((c) => c.status === st).sort((a, b) => b.flags.length - a.flags.length || b.id - a.id);
        return (
          <div className="col" key={st}>
            <div className="col-head">
              <span className="idx">0{i + 1}</span>
              <span className="nm">{STAGES[i]}</span>
              <span className="t4">{col.length}</span>
            </div>
            <div className="col-body">
              {col.length ? (
                col.map((c) => (
                  <CardTile key={c.id} c={c} forms={forms} activity={c.assignee ? busy.get(c.assignee) : undefined} />
                ))
              ) : (
                <EmptyStage stage={i} />
              )}
            </div>
          </div>
        );
      })}
      {/* how cards come to exist, said once below the columns while there are none */}
      {!cards.length && (
        <div className="board-hint">
          <Icon name="chat" size={14} />
          较大的工作 lead 会建成任务卡，小事直接在对话里完成。你也可以在任何一条消息上选「转成任务卡」。
        </div>
      )}
    </div>
  );
}
