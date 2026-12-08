// The 任务 tab: the group's cards by stage — 待开始, 进行中, 已完成. Each stage folds (已完成 starts
// folded) and so does each card (folded by default; a finished card folds to one line). 已完成 lists
// its newest cards a page at a time.
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { stageName, useForms } from "../../design/helpers";
import { type Card, type Member, STATUSES } from "../../lib/api";
import { actions, EMPTY, stageCards, useStore } from "../../lib/store";
import { EmptyStage } from "./EmptyStage";
import { StageMark } from "./StageArt";
import { TaskCard } from "./TaskCard";

export function TasksTab({ groupId }: { groupId: number }) {
  const { t } = useTranslation("tasks");
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const stagesOpen = useStore((s) => s.stagesOpen);
  const doneShown = useStore((s) => s.doneShown);
  const forms = useForms(members);
  const busy = useMemo(
    () => new Map(members.filter((m) => m.status === "working").map((m) => [m.name, m.activity])),
    [members],
  );
  return (
    <div className="ptab-body task-tab">
      {!cards.length && <p className="ptab-note">{t("note")}</p>}
      {STATUSES.map((st, i) => {
        const all = stageCards(cards, st);
        const list = st === "done" ? all.slice(0, doneShown) : all;
        const open = stagesOpen[st];
        return (
          <section className={`task-stage ${open ? "is-open" : ""}`} key={st}>
            <button
              type="button"
              className="task-stage-head"
              aria-expanded={open}
              onClick={() => actions.setStageOpen(st, !open)}
            >
              <StageMark
                stage={i}
                size={15}
                live={st === "doing" && all.some((c) => !!c.assignee && busy.has(c.assignee))}
              />
              <span className="grow">{stageName(i)}</span>
              <span className="t4">{all.length}</span>
              <svg className="task-stage-chev" viewBox="0 0 12 12" width="12" height="12" aria-hidden>
                <path d="M4.2 2.6q2.3 1.6 3.6 3.4q-1.4 1.9-3.6 3.4" />
              </svg>
            </button>
            {open &&
              (all.length ? (
                <div className={`task-stage-list ${st === "done" ? "task-stage-list--done" : ""}`}>
                  {list.map((c) => (
                    <TaskCard
                      key={c.id}
                      card={c}
                      members={members}
                      forms={forms}
                      activity={c.assignee && st === "doing" ? busy.get(c.assignee) : undefined}
                    />
                  ))}
                  {all.length > list.length && (
                    <button type="button" className="task-more" onClick={() => actions.showMoreDone()}>
                      {t("more")} <span className="t4">{t("moreLeft", { count: all.length - list.length })}</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="stage-empty-slot">
                  <EmptyStage stage={i} />
                </div>
              ))}
          </section>
        );
      })}
    </div>
  );
}
