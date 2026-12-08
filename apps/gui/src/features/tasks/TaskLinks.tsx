// How cards hang together on the board: a parent's subtasks and their progress, the quiet chip on a
// card that waits on others (it ticks and leaves when the last of them is done), and the links in an
// opened card (its parent, what it waits on, what waits on it), each one a way to that card.
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import { STATUS_STAGE } from "../../design/helpers";
import type { Card } from "../../lib/api";
import { actions } from "../../lib/store";
import { StageMark } from "./StageArt";

const ids = (list: number[]) => list.map((id) => `#${id}`).join(", ");

/**
 * "waits on #A": a clock face. When the last dependency is done the hands give way to a tick and the
 * chip leaves; it is kept on screen (with what it waited on) until that has played. `short` (a
 * one-line row): the clock and the ids only.
 */
export function WaitChip({ ids: waiting, short = false }: { ids: number[]; short?: boolean }) {
  const { t } = useTranslation("tasks");
  const key = waiting.join(",");
  const [kept, setKept] = useState(key);
  // what it waits on now, or (once that is empty) what it waited on while the chip leaves
  if (key && key !== kept) setKept(key);
  if (!kept) return null;
  const leaving = !key;
  const list = kept.split(",").map(Number);
  return (
    <span
      className={`wait-chip ${leaving ? "is-leaving" : ""}`}
      title={t("waitsOnTitle", { ids: ids(list) })}
      onAnimationEnd={(e) => leaving && e.animationName === "wait-out" && setKept("")}
    >
      <svg viewBox="0 0 12 12" aria-hidden>
        <circle className="wait-face" cx="6" cy="6" r="4.6" />
        <g className="wait-hands">
          <path className="wait-min" d="M6 6V3.3" />
          <path d="M6 6h1.9" />
        </g>
        <path className="wait-tick" d="M3.9 6.2l1.4 1.4 2.8-3" pathLength={1} />
      </svg>
      {short ? ids(list) : t("waitsOn", { ids: ids(list) })}
    </span>
  );
}

/** A parent's progress: one segment per subtask (done filled, in progress half), then done/total. */
export function SubtaskProgress({ kids }: { kids: Card[] }) {
  const { t } = useTranslation("tasks");
  const done = kids.filter((k) => k.status === "done").length;
  return (
    <span className="kid-progress" title={t("progress", { done, total: kids.length })}>
      <span className="kid-bar" aria-hidden>
        {kids.map((k) => (
          <i key={k.id} className={`is-${k.status}`} />
        ))}
      </span>
      <span className="kid-count">
        {done}/{kids.length}
      </span>
    </span>
  );
}

/** The subtasks inside their parent; named as a section when the parent is unfolded. */
export function Subtasks({ open, children }: { open: boolean; children: ReactNode }) {
  const { t } = useTranslation("tasks");
  return (
    <div className="tcard-kids">
      {open && <span className="tcard-sec-h">{t("links.children")}</span>}
      {children}
    </div>
  );
}

/** In an opened card: its parent, the cards it waits on and the cards waiting on it. */
export function CardLinks({ card, cards }: { card: Card; cards: Card[] }) {
  const { t } = useTranslation("tasks");
  const groups = [
    ["parent", card.parent ? [card.parent] : []],
    ["after", card.after ?? []],
    ["unblocks", card.unblocks ?? []],
  ] as const;
  if (groups.every(([, list]) => !list.length)) return null;
  return (
    <>
      {groups.map(
        ([kind, list]) =>
          list.length > 0 && (
            <div className="tcard-sec" key={kind}>
              <span className="tcard-sec-h">{t(`links.${kind}`)}</span>
              <div className="tlinks">
                {list.map((id) => (
                  <CardLink key={id} id={id} card={cards.find((c) => c.id === id)} />
                ))}
              </div>
            </div>
          ),
      )}
    </>
  );
}

function CardLink({ id, card }: { id: number; card?: Card }) {
  const { t } = useTranslation("tasks");
  return (
    <button
      type="button"
      className="tlink"
      disabled={!card}
      title={card ? t("links.open") : undefined}
      onClick={() => actions.openCard(id)}
    >
      {card && <StageMark stage={STATUS_STAGE[card.status]} size={14} />}
      <span className="task-id">#{id}</span>
      <span className="tlink-title">{card?.title ?? t("links.gone")}</span>
      <svg className="tlink-go" viewBox="0 0 12 12" width="12" height="12" aria-hidden>
        <path d="M2.5 6h6.5M6.5 3.2L9.3 6 6.5 8.8" />
      </svg>
    </button>
  );
}
