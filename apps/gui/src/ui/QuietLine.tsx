// What is out of the way, behind one line at the end of its list: a word, how many, and the arrow on the right edge.
import type { ReactNode } from "react";

import { Icon } from "../design";

/** `open` is missing where the line opens a window instead of unfolding in place. */
export function QuietLine({
  open,
  count,
  detail,
  onClick,
  children,
}: {
  open?: boolean;
  count?: number;
  detail?: ReactNode;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="quiet-line"
      aria-expanded={open}
      aria-haspopup={open === undefined ? "dialog" : undefined}
      onClick={onClick}
    >
      <span className="clip">{children}</span>
      {count !== undefined && <span className="board-count">{count}</span>}
      {detail != null && detail !== "" && <span className="quiet-detail clip">{detail}</span>}
      <Icon name="chevron-right" size={16} />
    </button>
  );
}
