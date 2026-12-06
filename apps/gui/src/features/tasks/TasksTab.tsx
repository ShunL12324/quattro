// The 任务 tab (what the board was): the group's cards by stage — 待开始, 进行中, 已完成 — each with
// its owner and what the owner is doing now. A card opens in the panel (wider), with a way back.
import { useMemo } from "react";

import { Avatar, Flag, Icon, WorkDot } from "../../design";
import { STAGES, useForms } from "../../design/helpers";
import { type Card, type Member, STATUSES } from "../../lib/api";
import { activityLabel } from "../../lib/format";
import { actions, EMPTY, useStore } from "../../lib/store";
import { EmptyStage } from "./EmptyStage";
import { TaskDetail } from "./TaskDetail";

const STAGE_ICON = ["stage-queued", "stage-active", "stage-done"] as const;

function CardTile({ c, forms, activity }: { c: Card; forms: Record<string, string>; activity?: string }) {
  // the owner is running right now (its current step, as on its tile above)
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

export function TasksTab({ groupId }: { groupId: number }) {
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const openCard = useStore((s) => s.openCard);
  const forms = useForms(members);
  const busy = useMemo(
    () => new Map(members.filter((m) => m.status === "working").map((m) => [m.name, m.activity])),
    [members],
  );
  if (openCard !== null && cards.some((c) => c.id === openCard))
    return <TaskDetail key={openCard} groupId={groupId} cardId={openCard} />;
  return (
    <div className="ptab-body task-tab">
      {!cards.length && <p className="ptab-note">较大的工作 lead 会建成任务卡，小事直接在对话里完成。</p>}
      {STATUSES.map((st, i) => {
        const list = cards
          .filter((c) => c.status === st)
          .sort((a, b) => b.flags.length - a.flags.length || b.id - a.id);
        return (
          <section className="task-stage" key={st}>
            <h3 className="task-stage-head">
              <Icon name={STAGE_ICON[i]} size={14} />
              <span className="grow">{STAGES[i]}</span>
              <span className="t4">{list.length}</span>
            </h3>
            {list.length ? (
              <div className="task-stage-list">
                {list.map((c) => (
                  <CardTile
                    key={c.id}
                    c={c}
                    forms={forms}
                    activity={c.assignee && c.status === "doing" ? busy.get(c.assignee) : undefined}
                  />
                ))}
              </div>
            ) : (
              <div className="stage-empty-slot">
                <EmptyStage stage={i} />
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
