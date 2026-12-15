import { type ReactNode, useEffect, useState } from "react";

import { ms, reduced } from "../design/motion";

/** Content that unfolds in place and folds back: the kit's `.unfold` (grid rows 0fr ↔ 1fr,
 *  design/css/tasks.css). It stays mounted while it folds, so the motion plays both ways; with
 *  reduced motion it shows and goes at once. Not for rows inside the chat's virtual list. */
export function Unfold({
  open,
  children,
  id,
  className = "",
}: {
  open: boolean;
  children: ReactNode;
  id?: string;
  className?: string;
}) {
  const [mounted, setMounted] = useState(open);
  const [expanded, setExpanded] = useState(open);
  // follow `open` during render: mount at once when opening, start folding at once when closing
  if (open && !mounted) setMounted(true);
  if (!open && expanded) setExpanded(false);
  useEffect(() => {
    if (open) {
      // mounted folded first, then opened on a later frame so the rows transition
      let inner = 0;
      const outer = requestAnimationFrame(() => (inner = requestAnimationFrame(() => setExpanded(true))));
      return () => {
        cancelAnimationFrame(outer);
        cancelAnimationFrame(inner);
      };
    }
    const gone = window.setTimeout(() => setMounted(false), reduced() ? 0 : ms("shift"));
    return () => window.clearTimeout(gone);
  }, [open]);
  if (!mounted) return null;
  return (
    <div id={id} className={`unfold ${expanded ? "is-open" : ""} ${className}`} inert={!open}>
      <div>{children}</div>
    </div>
  );
}
