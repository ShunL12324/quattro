// What the new look's side panel is made of (design/css/side.css): parts with a heading, rows with a mark, one
// quiet line under the title and a time at the end, and what folds away in place.
import { type ReactNode } from "react";

import { Icon } from "../../design";
import { prepares } from "../../lib/prepare";
import { tip } from "../../ui/tooltip";
import { Unfold } from "../../ui/Unfold";
import { type RingTone, TaskRing } from "../tasks/TaskRing";
import { useFold } from "./folds";

export type Mark = "works" | "asks" | "next" | "waits" | "done" | "failed";
const RINGS: Record<Exclude<Mark, "done" | "failed">, { tone: RingTone; waiting?: boolean; running?: boolean }> = {
  works: { tone: "accent", running: true },
  asks: { tone: "warn", waiting: true },
  next: { tone: "muted" },
  waits: { tone: "muted", waiting: true },
};

/** `part`: how much is done where that is counted; work under way without a count is half. `just`: done just now. */
export function Ring({ mark, part, just }: { mark: Mark; part?: number; just?: boolean }) {
  if (mark === "done" || mark === "failed")
    return (
      <span className={`rp-ring ${mark === "done" ? "good" : "bad"} ${just ? "just" : ""}`}>
        <Icon name={mark === "done" ? "check" : "warning"} size={16} />
      </span>
    );
  return (
    <span className="rp-ring">
      <TaskRing {...RINGS[mark]} percent={part === undefined ? (mark === "works" ? 50 : 0) : part * 100} />
    </span>
  );
}

export const Sep = () => <i className="rp-sep">·</i>;
export const Chevron = () => (
  <span className="rp-chev">
    <Icon name="chevron-right" size={14} />
  </span>
);

export function Row({
  mark,
  title,
  sub,
  end,
  className = "",
  expanded,
  current,
  hint,
  opens,
  onClick,
}: {
  mark: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  end?: ReactNode;
  className?: string;
  expanded?: boolean;
  /** Its page is the one open. */
  current?: boolean;
  hint?: string;
  /** The thread a click opens: made ready while the pointer rests on the row. */
  opens?: number;
  /** Absent: the row only says something. */
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      className={`rp-row ${className}`}
      aria-expanded={expanded}
      aria-current={current ? "page" : undefined}
      disabled={!onClick}
      {...tip(hint)}
      {...(opens === undefined ? {} : prepares(() => opens))}
      onClick={onClick}
    >
      {mark}
      <span className="rp-text">
        <span className="rp-title">{title}</span>
        {(sub || end) && (
          <span className="rp-sub">
            <span className="rp-sub-in">{sub}</span>
            {end && <span className="rp-end">{end}</span>}
          </span>
        )}
      </span>
    </button>
  );
}

/** One line that opens what is under it. */
export function Fold({
  id,
  mark,
  label,
  just,
  children,
}: {
  id: string;
  mark?: ReactNode;
  label: ReactNode;
  just?: boolean;
  children: ReactNode;
}) {
  const [open, toggle] = useFold(id);
  return (
    <div className="rp-fold">
      <button type="button" className={`rp-foldline ${just ? "just" : ""}`} aria-expanded={open} onClick={toggle}>
        {mark}
        <span className="rp-foldlabel">{label}</span>
        <Chevron />
      </button>
      <Unfold open={open}>{children}</Unfold>
    </div>
  );
}

export function Part({
  name,
  label,
  count,
  tail,
  children,
}: {
  name: string;
  label?: string;
  count?: ReactNode;
  tail?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rp-part" data-part={name} aria-label={label}>
      {label && (
        <div className="rp-heading">
          <h3>{label}</h3>
          {count !== undefined && <span className="rp-count">{count}</span>}
          {tail}
        </div>
      )}
      {children}
    </section>
  );
}
