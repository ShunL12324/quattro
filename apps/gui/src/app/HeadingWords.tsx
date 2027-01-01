// Beside and under the title over a chat: who leads it and what is to come out of it; closed, when that was.
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { MarkdownBody } from "../features/chat/Markdown";
import type { Group } from "../lib/api";
import { everyMinute } from "../lib/everyMinute";
import { besideName, fullTime, shownName, timeAgo } from "../lib/format";
import { useTeam } from "../lib/store";
import { goalLine } from "../lib/threads";
import { leaveMenu } from "../ui/leaveMenu";
import { tip } from "../ui/tooltip";

const NOBODY = new Set<string>();

export function HeadingOwner({ group }: { group: Group }) {
  const team = useTeam(group.id);
  const owner = team.find((m) => (group.work?.owner ? m.name === group.work.owner : m.is_lead));
  if (group.draft || !owner) return null;
  const said = `${shownName(owner.name)} ${besideName(owner)}`.trim();
  return (
    <span className="heading-owner clip" {...tip(said, { clipped: true })}>
      {said}
    </span>
  );
}

export function HeadingLine({ group }: { group: Group }) {
  if (group.project === undefined || group.draft) return null;
  if (group.closed_at) return <ClosedAgo at={group.closed_at} />;
  const line = goalLine(group);
  return line ? <Goal key={group.id} line={line} full={wholeGoal(group.work?.goal.trim() || line, line)} /> : null;
}

/** The goal from its line on: without the "Outcome:" that stands before it in the text. */
function wholeGoal(goal: string, line: string) {
  const at = goal.split("\n", 1)[0].indexOf(line);
  return at > 0 ? goal.slice(at) : goal;
}

function ClosedAgo({ at }: { at: string }) {
  const { t } = useTranslation("app");
  const ago = useSyncExternalStore(everyMinute, () => timeAgo(at) ?? "");
  return (
    <time className="heading-line-two" dateTime={at} {...tip(fullTime(at))}>
      {t("threads.closedAgo", { ago })}
    </time>
  );
}

/** One line; the whole of it opens under it. */
function Goal({ line, full }: { line: string; full: string }) {
  const { t } = useTranslation("app");
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = pop.current;
    if (!open || !el) return;
    const place = () => {
      const r = button.current!.getBoundingClientRect();
      el.style.top = `${r.bottom + 6}px`;
      el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - el.offsetWidth - 8))}px`;
      el.style.maxHeight = `${Math.max(120, window.innerHeight - r.bottom - 16)}px`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="heading-line-two heading-goal"
        popoverTarget="goal-pop"
        aria-expanded={open}
        {...tip(line, { clipped: true })}
      >
        <span className="clip">{line}</span>
      </button>
      <div
        ref={pop}
        id="goal-pop"
        popover="auto"
        role="group"
        className="goal-pop md"
        aria-label={t("threads.goal")}
        // (a long one scrolls with the keys)
        tabIndex={-1}
        onBeforeToggle={(e) => {
          if (e.newState === "closed") leaveMenu(e.currentTarget);
        }}
        onToggle={(e) => setOpen(e.newState === "open")}
      >
        {open && <MarkdownBody text={full} names={NOBODY} />}
      </div>
    </>
  );
}
