// Keeps an unfolding row where it is.

export function scrollParentOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === "auto" || overflowY === "scroll") return p;
  }
  return null;
}

/** The list fades out at its end: what unfolded stands clear of that. */
const EDGE = 20;

/** Runs `change` with `row` at the same height in view, also when a row above it folds; then shows as much of what
 *  unfolded as there is room for, its start first. */
export function inPlace(row: HTMLElement, change: () => void) {
  const before = row.getBoundingClientRect().top;
  change();
  const scroller = scrollParentOf(row);
  if (!scroller) return;
  scroller.scrollTop += row.getBoundingClientRect().top - before;
  const view = scroller.getBoundingClientRect();
  const now = row.getBoundingClientRect();
  const hidden = now.bottom + EDGE - view.bottom;
  if (hidden > 0) scroller.scrollTop += Math.min(hidden, Math.max(0, now.top - view.top));
}
