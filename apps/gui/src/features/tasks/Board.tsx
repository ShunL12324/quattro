// The board (design/js/pages/board.js): how far the group's cards are (a ring with one segment per
// card), then the cards by stage — 进行中 first, then 待开始, then 已完成 (a page at a time). A stage
// with no cards is left out. When a card is done, its check flies into the ring, the counts roll and
// the card moves into 已完成 while the rows around it make room (design/js/choreography.js).
import { useLayoutEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../design";
import { lib, useForms } from "../../design/helpers";
import { animate, arrive, delay, reduced, roll, token } from "../../design/motion";
import { type Card, type CardStatus, type Member } from "../../lib/api";
import { actions, EMPTY, stageCards, useStore } from "../../lib/store";
import { TaskRow } from "./TaskRow";

/** The stages in the order the board shows them. */
const ORDER: CardStatus[] = ["doing", "todo", "done"];
/** Up to this many cards the ring has a segment each; more, and it is one arc. */
const SEGMENTS = 24;

export function Board({ groupId, cards }: { groupId: number; cards: Card[] }) {
  const { t } = useTranslation(["tasks", "common"]);
  const members = useStore((s) => s.members[groupId] ?? EMPTY) as Member[];
  const stagesOpen = useStore((s) => s.stagesOpen);
  const doneShown = useStore((s) => s.doneShown);
  const forms = useForms(members);
  const busy = useMemo(() => new Set(members.filter((m) => m.status === "working").map((m) => m.name)), [members]);
  const top = useMemo(() => cards.filter((c) => !c.parent || !cards.some((p) => p.id === c.parent)), [cards]);
  const done = top.filter((c) => c.status === "done").length;
  const all = top.length > 0 && done === top.length;
  const board = useRef<HTMLElement>(null);
  useLanding(board, cards, stagesOpen.done);
  // no title under the tab: how far the board is sits at the end of the first stage shown, or on
  // its own line once every card is done
  const first = ORDER.find((st) => stageCards(cards, st).length > 0);
  const progress = (
    <span className="board-head">
      <small aria-live="polite">
        {all ? (
          t("allDone")
        ) : (
          <>
            {t("doneLead")} <Count value={done} className="total" /> {t("doneTail", { total: top.length })}
          </>
        )}
      </small>
      <Dial total={top.length} done={done} />
    </span>
  );

  return (
    <section className={`board ${all ? "all-done" : ""}`} ref={board}>
      {all && progress}
      {ORDER.map((st) => {
        const list = stageCards(cards, st);
        if (!list.length) return null;
        const open = stagesOpen[st];
        const shown = st === "done" ? list.slice(0, doneShown) : list;
        return (
          <section className={`board-stage ${open ? "open" : ""}`} data-stage={st} key={st}>
            <button
              type="button"
              className="board-stage-title"
              aria-expanded={open}
              onClick={() => actions.setStageOpen(st, !open)}
            >
              <b>{t(`common:stage.${st}`)}</b>
              <Count value={list.length} className="board-count" />
              {st === first && !all && progress}
              <Icon name="chevron-right" size={14} />
            </button>
            {open && (
              <div className="board-stage-list">
                {shown.map((c) => (
                  <TaskRow key={c.id} card={c} cards={cards} forms={forms} busy={busy} />
                ))}
                {list.length > shown.length && (
                  <button type="button" className="task-more" onClick={() => actions.showMoreDone()}>
                    {t("more")} <span>{t("moreLeft", { count: list.length - shown.length })}</span>
                  </button>
                )}
              </div>
            )}
          </section>
        );
      })}
    </section>
  );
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

/** The progress ring: a segment per card (filled when done), or one arc for many cards; all done,
 *  the segments close into a ring with a check. */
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
        // up to 11: round ends with a wide gap; 12 to 24: flat ends 4° apart (round ends would touch)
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

/** Where a card's row and its stage mark were when last drawn, and a copy of the subtasks it listed
 *  (to fold away once it is done and they are gone). */
type Seen = { status: CardStatus; top: number; mark: DOMRect | null; subs: { copy: Node; height: number } | null };

/** How long a done parent's subtasks take to fold away before its check flies. */
const FOLD = 284;

/**
 * The landing of a card that is done (a "card" event): a parent's subtasks fold up into it, its stage
 * mark's check flies into the ring, then the card settles into 已完成 (opened for it) while the rows
 * around it slide to their new places. The data is never held back for this: the copy of the folding
 * subtasks is drawn over the already updated board.
 */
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
    // a card done while 已完成 is folded: open it first, and play once it shows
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
      const wait = (folds ? FOLD : 0) + parseFloat(token("shift"));
      const moves: [HTMLElement, number][] = rows.flatMap((row) => {
        const was = before.get(+row.dataset.task!);
        return was ? [[row, was.top - row.getBoundingClientRect().top] as [HTMLElement, number]] : [];
      });
      for (const row of landed) {
        const was = before.get(+row.dataset.task!)!;
        if (was.subs) foldAway(row, was.subs.copy, was.subs.height);
        if (was.mark && dial) {
          const from = was.mark;
          void delay(folds ? FOLD : 0).then(() => fly(from, dial));
        }
      }
      for (const [row, y] of moves) {
        if (!y) continue;
        if (landed.includes(row)) {
          const lift = token("lift");
          row.classList.add("landing");
          const run = animate(
            row,
            [
              { translate: `0 ${y}px`, scale: "1", boxShadow: "none" },
              { translate: `0 ${y}px`, scale: ".97", boxShadow: lift, offset: 0.16 },
              { translate: "none", scale: ".97", boxShadow: lift, offset: 0.83 },
              { translate: "none", scale: "1", boxShadow: "none" },
            ],
            460,
            "flow",
            wait,
          );
          if (run) run.onfinish = run.oncancel = () => row.classList.remove("landing");
          else row.classList.remove("landing");
        } else animate(row, [{ translate: `0 ${y}px` }, { translate: "none" }], "step", "ease", wait);
      }
      if (dial) {
        const earned = dial.querySelectorAll(".earned");
        const last = earned[earned.length - 1];
        void delay(wait).then(() => {
          if (last && !dial.querySelector(".ok"))
            animate(last, [{ strokeDasharray: "0 360" }, { strokeDasharray: last.getAttribute("stroke-dasharray")! }]);
          animate(dial, [{ scale: "1" }, { scale: "1.12" }, { scale: "1" }], "step", "settle");
          const ok = dial.querySelector(".ok");
          if (ok) {
            animate(ok, [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], "step", "ease", 160);
            arrive(el.querySelector(".board-title h3"));
          }
        });
      }
    }
    seen.current = new Map(
      rows.map((r) => {
        const id = +r.dataset.task!;
        const mark = r.querySelector(".task-state")?.getBoundingClientRect() ?? null;
        const list = r.querySelector<HTMLElement>(":scope > .subtasks");
        const subs = list ? { copy: list.cloneNode(true), height: list.offsetHeight } : null;
        return [id, { status: status.get(id) ?? "todo", top: r.getBoundingClientRect().top, mark, subs }];
      }),
    );
    // cards not drawn now (a folded stage) keep their status, so their landing is still seen
    for (const c of cards)
      if (!seen.current.has(c.id)) seen.current.set(c.id, { status: c.status, top: 0, mark: null, subs: null });
  }, [board, cards, doneOpen]);
}

/** A done parent's subtasks (a copy of the list it showed) gathering up under its title and folding
 *  away (design/js/pages/board.js `complete`). */
function foldAway(row: HTMLElement, copy: Node, height: number) {
  const list = copy as HTMLElement;
  list.setAttribute("aria-hidden", "true");
  list.classList.add("folding");
  row.append(list);
  const top = list.getBoundingClientRect().top;
  list.querySelectorAll<HTMLElement>(":scope > .subtask").forEach((line, j) => {
    const y = top - line.getBoundingClientRect().top - 16;
    animate(
      line,
      [
        { transform: "none", opacity: 1 },
        { opacity: 0, offset: 0.42 },
        { transform: `translateY(${y}px) scale(.9)`, opacity: 0 },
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

/** A check flying from a card's stage mark into the ring (design: `.flight`). */
function fly(from: DOMRect, dial: SVGElement) {
  const to = dial.getBoundingClientRect();
  const dx = to.x + to.width / 2 - from.x - from.width / 2;
  const dy = to.y + to.height / 2 - from.y - from.height / 2;
  const dot = document.createElement("span");
  dot.className = "flight";
  dot.innerHTML = (lib("QIcons").icon as (n: string, o: object) => string)("check", { size: 14 });
  dot.style.left = from.x + from.width / 2 - 9 + "px";
  dot.style.top = from.y + from.height / 2 - 9 + "px";
  document.body.append(dot);
  const pass = animate(
    dot,
    [
      { transform: "none" },
      { transform: `translate(${dx * 0.35}px,${dy * 0.82}px) scale(.5)`, offset: 0.52 },
      { transform: `translate(${dx}px,${dy}px) scale(.21)` },
    ],
    "shift",
    "flow",
  );
  if (pass) pass.onfinish = pass.oncancel = () => dot.remove();
  else dot.remove();
}
