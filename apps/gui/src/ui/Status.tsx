// Counts as a component, not bare text (design/js/kit.js tally(), statusSummary(); gauge.css
// .status-summary): one count, a fraction, or the members' working / waiting set with one tip.
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { tip } from "./tooltip";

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

/** How many members work and wait: a solid dot and a hollow one, like beside their portraits; what
 *  they mean in the tip. Nothing when all are idle. */
export function StatusSummary({ working, waiting }: { working: number; waiting: number }) {
  const { t } = useTranslation("common");
  const items = (
    [
      ["working", working],
      ["waiting", waiting],
    ] as const
  ).filter(([, n]) => n > 0);
  if (!items.length) return null;
  const description = items.map(([state, n]) => t(`tally.${state}`, { count: n })).join(t("listSeparator"));
  return (
    <span className="status-summary" role="img" aria-label={description} tabIndex={0} {...tip(description)}>
      {items.map(([state, n]) => (
        <span key={state} className="status-item">
          <span data-state={state} />
          {n}
        </span>
      ))}
    </span>
  );
}
