// Counts as a component, not bare text (design/js/kit.js tally(); gauge.css .status-summary): one
// count or a fraction; and a member's working / waiting mark.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";

/** One count (a stage, a folder), or done / total (subtasks). `children` replaces the number, for a
 *  count that rolls in place. */
export function Tally({
  count,
  total,
  className = "",
  children,
}: {
  count: number;
  total?: number;
  className?: string;
  children?: ReactNode;
}) {
  const { t } = useTranslation("common");
  if (total === undefined) return <span className={`status-summary ${className}`}>{children ?? count}</span>;
  return (
    <span className={`status-summary ${className}`} role="img" aria-label={t("tally.fraction", { count, total })}>
      {children ?? count}
      <span className="status-slash">/</span>
      {total}
    </span>
  );
}

/** A member's state as a 16 px mark (design/js/kit.js statusMark()): the turning activity arc while it
 *  works, a clock while it waits. The same mark heads the counts and each row's time. */
export function StatusMark({ state }: { state: "working" | "waiting" }) {
  return (
    <span data-state={state} aria-hidden="true">
      <Icon name={state === "working" ? "stage-active" : "clock"} size={16} />
    </span>
  );
}
