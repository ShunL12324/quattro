// The 任务 tab (design/js/pages/board.js): the board — progress over the group's cards, and the
// cards by stage (进行中, 待开始, 已完成) — or one card's detail.
// A card's detail is pushed in the panel's own width: the board moves 16 px left and fades out while
// the detail comes in from 16 px right (detail.css); going back reverses it. The board stays mounted
// under an open detail, so going back finds it where it was: scrolled as before, the card marked.
import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { leaveCopy, reduced } from "../../design/motion";
import { type Card } from "../../lib/api";
import { EMPTY, useStore } from "../../lib/store";
import { Board } from "./Board";
import { TaskDetail } from "./TaskDetail";

export function TasksTab({ groupId }: { groupId: number }) {
  const { t } = useTranslation("tasks");
  const cards = useStore((s) => s.cards[groupId] ?? EMPTY) as Card[];
  const detail = useStore((s) => s.taskDetail);
  const card = detail === null ? undefined : cards.find((c) => c.id === detail);
  const open = card?.id ?? null;
  const board = useRef<HTMLDivElement>(null);
  const shown = useRef(open);
  const scrolled = useRef(0);
  useLayoutEffect(() => {
    const list = board.current;
    const scroller = list?.closest<HTMLElement>(".panel-tab");
    const before = shown.current;
    shown.current = open;
    if (!list || !scroller) return;
    if (before === null && open !== null) {
      // the board, still drawn above the new detail, leaves as a copy
      scrolled.current = scroller.scrollTop;
      leaveCopy(list, scroller, "push-out");
      list.hidden = true;
      scroller.scrollTop = 0;
    } else if (open === null) {
      list.hidden = false;
      if (before === null) return;
      scroller.scrollTop = scrolled.current;
      if (reduced()) return;
      list.classList.add("push-back-in");
      list.addEventListener("animationend", () => list.classList.remove("push-back-in"), { once: true });
    } else {
      list.hidden = true;
    }
  }, [open]);
  return (
    <>
      <div ref={board} className="ptab-body task-tab">
        {cards.length ? <Board groupId={groupId} cards={cards} /> : <p className="panel-note">{t("note")}</p>}
      </div>
      {card && <TaskDetail key={card.id} card={card} />}
    </>
  );
}
