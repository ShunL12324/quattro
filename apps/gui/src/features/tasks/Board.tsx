// The Silver task board: all-done completion dial when every task is finished, stages
// (进行中 / 待开始 / 已完成) with counts and fold toggles,
// and landing choreography when a task finishes.
import { Fragment, useLayoutEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { iconMotion, useForms } from "../../design/helpers";
import { animate, arrive, delay, ms, reduced, roll } from "../../design/motion";
import { type Card, type CardStatus } from "../../lib/api";
import { stageCards } from "../../lib/cards";
import { actions, STAGE_PAGE, useStore, useTeam } from "../../lib/store";
import { threadTitle } from "../../lib/threads";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { ShowMore } from "./ShowMore";
import { TaskRow } from "./TaskRow";

/** The stages in the order the board shows them. */
const ORDER: CardStatus[] = ["doing", "todo", "done"];
/** Up to this many cards the ring has a segment each; more, and it is one arc. */
const SEGMENTS = 24;

export function Board({ groupId, cards }: { groupId: number; cards: Card[] }) {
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
  const total = stages.reduce((n, [, list]) => n + list.length, 0);
  const done = stages.find(([st]) => st === "done")![1].length;
  const all = total > 0 && done === total;
  const board = useRef<HTMLElement>(null);

  useLanding(board, cards, stagesOpen.done);

  const doneText = t("boardProgress", { done, total });

  return (
    <section className={`board ${all ? "is-all-done" : ""}`} ref={board}>
      {all && (
        <div className="all-done" role="status">
          <Dial total={total} done={done} />
          <div className="stack">
            <b>{t("allDone")}</b>
            <small>{t("allDoneCount", { done, total })}</small>
          </div>
        </div>
      )}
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
                <Icon name="chevron-right" size={14} />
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

/** The completion ring: closed arc + check when all done, or segmented/arc progress. */
function Dial({ total, done }: { total: number; done: number }) {
  const step = 360 / Math.max(total, 1);
  const segmented = total > 1 && total <= SEGMENTS;
  const all = total > 0 && done === total;
  return (
    <svg className="dial" viewBox="0 0 40 40" aria-hidden="true">
      {all ? (
        <>
          <circle className="earned" cx="20" cy="20" r="17" />
          <path className="ok" d="M13 20l5 5 10-11" pathLength={1} />
        </>
      ) : segmented ? (
        Array.from({ length: total }, (_, j) => (
          <circle
            key={j}
            transform={`rotate(${j * step - (total < 12 ? 79 : 88)} 20 20)`}
            cx="20"
            cy="20"
            r="17"
            pathLength={360}
            strokeDasharray={`${step - (total < 12 ? 22 : 4)} 360`}
            strokeLinecap={total < 12 ? undefined : "butt"}
            className={j < done ? "earned" : ""}
          />
        ))
      ) : (
        <>
          <circle cx="20" cy="20" r="17" />
          {done > 0 && (
            <circle
              className="earned"
              transform="rotate(-90 20 20)"
              cx="20"
              cy="20"
              r="17"
              pathLength={360}
              strokeDasharray={`${(done / Math.max(total, 1)) * 360} 360`}
            />
          )}
        </>
      )}
    </svg>
  );
}

/** Where a card's row (null: it had none) and its stage mark were when last drawn, and a copy of its open subtasks. */
type Seen = {
  status: CardStatus;
  top: number | null;
  mark: DOMRect | null;
  subs: { copy: Node; height: number } | null;
};

/** How long a done parent's subtasks take to fold away before its check lands. */
const FOLD = 284;

/** Landing choreography when a card completes: open subtasks fold away, rows glide to new spots,
 *  and the all-done dial animates in when the last card completes. */
function useLanding(board: React.RefObject<HTMLElement | null>, cards: Card[], doneOpen: boolean) {
  const seen = useRef(new Map<number, Seen>());
  useLayoutEffect(() => {
    const el = board.current;
    if (!el) return;
    const rows = [...el.querySelectorAll<HTMLElement>(".task-card[data-task]")];
    const status = new Map(cards.map((c) => [c.id, c.status]));
    const landed = rows.filter((r) => {
      const before = seen.current.get(+r.dataset.task!);
      return before && before.status !== "done" && status.get(+r.dataset.task!) === "done";
    });
    if (landed.length === 0 && !doneOpen) {
      const gone = [...seen.current].some(([id, s]) => s.status !== "done" && status.get(id) === "done");
      if (gone) {
        actions.setStageOpen("done", true);
        return;
      }
    }
    if (landed.length && !reduced()) {
      const before = new Map(seen.current);
      const dial = el.querySelector<SVGElement>(".dial");
      const folds = landed.some((r) => before.get(+r.dataset.task!)?.subs);
      const wait = (folds ? FOLD : 0) + ms("shift");
      const moves: [HTMLElement, number][] = rows.flatMap((row) => {
        const was = before.get(+row.dataset.task!)?.top ?? null;
        return was === null ? [] : [[row, was - row.getBoundingClientRect().top] as [HTMLElement, number]];
      });
      for (const row of landed) {
        const was = before.get(+row.dataset.task!)!;
        if (was.subs) foldAway(row, was.subs.copy, was.subs.height);
        void delay(wait).then(() => iconMotion(row.querySelector(".task-ring-box svg"), true));
      }
      for (const [row, y] of moves) {
        if (y) animate(row, [{ translate: `0 ${y}px` }, { translate: "none" }], "step", "ease", wait);
      }
      if (dial) {
        const earned = dial.querySelectorAll(".earned");
        const last = earned[earned.length - 1];
        void delay(wait).then(() => {
          if (last && !dial.querySelector(".ok"))
            animate(last, [{ strokeDasharray: "0 360" }, { strokeDasharray: last.getAttribute("stroke-dasharray")! }]);
          const ok = dial.querySelector(".ok");
          if (ok) {
            animate(ok, [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], "step", "ease", 160);
            arrive(el.querySelector(".all-done .stack"));
          }
        });
      }
    }
    seen.current = new Map(
      rows.map((r) => {
        const id = +r.dataset.task!;
        const mark = r.querySelector(".task-ring-box")?.getBoundingClientRect() ?? null;
        const list = r.querySelector<HTMLElement>(":scope > .task-children");
        const subs = list ? { copy: list.cloneNode(true), height: list.offsetHeight } : null;
        return [id, { status: status.get(id) ?? "todo", top: r.getBoundingClientRect().top, mark, subs }];
      }),
    );
    for (const c of cards)
      if (!seen.current.has(c.id)) seen.current.set(c.id, { status: c.status, top: null, mark: null, subs: null });
  }, [board, cards, doneOpen]);
}

function foldAway(row: HTMLElement, copy: Node, height: number) {
  const list = copy as HTMLElement;
  list.setAttribute("aria-hidden", "true");
  list.classList.add("folding");
  row.append(list);
  const top = list.getBoundingClientRect().top;
  list.querySelectorAll<HTMLElement>(":scope > .child-task-row").forEach((line, j) => {
    const y = top - line.getBoundingClientRect().top - 16;
    animate(
      line,
      [
        { transform: "none", opacity: 1 },
        { opacity: 0, offset: 0.42 },
        { transform: `translateY(${y}px)`, opacity: 0 },
      ],
      "step",
      "flow",
      j * 12,
    );
  });
  const fold = animate(list, [{ height: height + "px" }, { height: "0px" }], FOLD, "flow");
  if (fold) fold.onfinish = fold.oncancel = () => list.remove();
  else list.remove();
}
