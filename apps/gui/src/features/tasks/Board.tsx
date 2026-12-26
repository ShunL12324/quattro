// The task board: the open work in stages (in progress, to do) with counts and fold toggles. The finished tasks are
// behind the line at its end (Finished.tsx).
import { Fragment, useLayoutEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { useForms } from "../../design/helpers";
import { animate, reduced, roll } from "../../design/motion";
import { type Card } from "../../lib/api";
import { stageCards } from "../../lib/cards";
import { actions, type OpenStage, STAGE_PAGE, useStore, useTeam } from "../../lib/store";
import { threadTitle } from "../../lib/threads";
import { ShowMore } from "../../ui/ShowMore";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { TaskRow } from "./TaskRow";

/** The stages in the order the board shows them. */
const ORDER: OpenStage[] = ["doing", "todo"];

/** `done`: how many are finished. */
export function Board({ groupId, cards, done }: { groupId: number; cards: Card[]; done: number }) {
  const { t } = useTranslation(["tasks", "common"]);
  const members = useTeam(groupId);
  const stagesOpen = useStore((s) => s.stagesOpen);
  const stageShown = useStore((s) => s.stageShown);
  const forms = useForms(members);
  // who works, and in Headquarters the names of the threads (in one string: the board is drawn when it changes)
  const working = useStore((s) =>
    JSON.stringify(
      [...new Set(cards.map((c) => c.group_id))].flatMap((id) =>
        (s.members[id] ?? []).filter((m) => m.status === "working").map((m) => `${id}:${m.name}`),
      ),
    ),
  );
  const busy = useMemo(() => new Set(JSON.parse(working) as string[]), [working]);
  const names = useStore((s) =>
    JSON.stringify(
      Object.fromEntries(s.groups.filter((g) => g.project === groupId).map((g) => [g.id, threadTitle(g)])),
    ),
  );
  const threads = useMemo(() => JSON.parse(names) as Record<number, string>, [names]);
  const stages = useMemo(
    () => ORDER.map((st) => [st, byThread(stageCards(cards, st), threads)] as const),
    [cards, threads],
  );
  const doneText = t("boardProgress", { done, total: stages.reduce((n, [, list]) => n + list.length, done) });
  const board = useRef<HTMLElement>(null);
  useGlide(board, cards);

  return (
    <section className="board" ref={board}>
      {stages.map(([st, list]) => {
        if (!list.length) return null;
        const open = stagesOpen[st];
        const shown = list.slice(0, stageShown[st]);
        return (
          <section className={`board-stage ${open ? "open" : ""}`} data-stage={st} key={st}>
            <div className="task-heading">
              <button
                type="button"
                className="board-stage-title"
                aria-expanded={open}
                onClick={() => actions.setStageOpen(st, !open)}
                {...tip(doneText)}
              >
                <b>{t(`common:stage.${st}`)}</b>
                <Count value={list.length} className="board-count" />
                <Icon name="chevron-right" size={16} />
              </button>
            </div>
            <Unfold open={open && shown.length > 0}>
              <div className="board-stage-list">
                {shown.map((c, i) => (
                  <Fragment key={c.id}>
                    {threads[c.group_id] && c.group_id !== shown[i - 1]?.group_id && (
                      <h4 className="task-thread clip">{threads[c.group_id]}</h4>
                    )}
                    <TaskRow card={c} cards={cards} members={members} forms={forms} busy={busy} />
                  </Fragment>
                ))}
                <ShowMore
                  left={list.length - shown.length}
                  page={STAGE_PAGE[st]}
                  onMore={() => actions.showMoreCards(st)}
                />
              </div>
            </Unfold>
          </section>
        );
      })}
    </section>
  );
}

/** The cards of a thread together, the threads in the order of their first card; before them those with no thread's
 *  name to stand under (Headquarters' own, and all in a thread). */
function byThread(cards: Card[], threads: Record<number, string>): Card[] {
  const groups = new Map<number, Card[]>([[0, []]]);
  for (const c of cards) {
    const key = threads[c.group_id] ? c.group_id : 0;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(c);
  }
  return [...groups.values()].flat();
}

/** A number that rolls its changed digits (motion.ts `roll`) instead of jumping. */
function Count({ value, className }: { value: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    if (el.dataset.value === undefined) {
      el.dataset.value = String(value);
      el.textContent = String(value);
    } else roll(el, value);
  }, [value]);
  return <span ref={ref} className={className} />;
}

/** When a task is finished and leaves the board, the rows under it glide to their new places. */
function useGlide(board: React.RefObject<HTMLElement | null>, cards: Card[]) {
  const seen = useRef(new Map<number, number>());
  useLayoutEffect(() => {
    const el = board.current;
    if (!el) return;
    const rows = [...el.querySelectorAll<HTMLElement>(".task-card[data-task]")];
    const now = new Map(rows.map((r) => [Number(r.dataset.task), r.offsetTop]));
    const before = seen.current;
    seen.current = now;
    const left = cards.some((c) => c.status === "done" && before.has(c.id) && !now.has(c.id));
    if (!left || reduced()) return;
    for (const row of rows) {
      const y = (before.get(Number(row.dataset.task)) ?? row.offsetTop) - row.offsetTop;
      if (y) animate(row, [{ translate: `0 ${y}px` }, { translate: "none" }], "step", "ease");
    }
  }, [board, cards]);
}
