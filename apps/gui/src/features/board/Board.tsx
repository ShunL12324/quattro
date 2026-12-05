// Task board: three stage columns, cards show only their flags.
import { useMemo } from "react";

import { Avatar, Flag } from "../../design";
import { formsFor, STAGES } from "../../design/helpers";
import { type Card, type Member, STATUSES } from "../../lib/api";
import { actions, EMPTY, useStore } from "../../lib/store";
function CardTile({ c, forms }: { c: Card; forms: Record<string, string> }) {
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
            <Avatar form={forms[c.assignee]} seed={`${c.group_id}:${c.assignee}`} size="sm" />
            <span className="owner-txt">{c.assignee}</span>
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
  return (
    // a click on empty board space closes the task peek; cards swap it
    <div
      className="board"
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest("button, a")) actions.openCard(null);
      }}
    >
      {!cards.length && (
        <div className="board-hint">
          还没有任务卡。较大的工作，lead 会拆成任务卡放在这里跟进；小事直接在对话里完成。
          <br />
          你也可以在任何一条消息上选「转成任务卡」。
        </div>
      )}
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
                col.map((c) => <CardTile key={c.id} c={c} forms={forms} />)
              ) : (
                <div className="col-empty">{cards.length > 0 && "暂无"}</div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
