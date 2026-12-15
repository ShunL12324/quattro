// The conversation's scroller (.history) and the reading position kept across changes to its rows.
//
// It scrolls from the top where the browser has scroll anchoring (chat.css): Chromium, so WebView2 on
// Windows, runs a wheel's smooth scroll on the compositor in offsets from the top, and a reverse
// (newest-at-zero) scroller growing above the view mid-scroll jumped by the added height: a page of
// older messages moved the view thousands of px up (#374). Anchoring keeps the rows in view instead,
// and moves a running smooth scroll with them. Without anchoring it stays a reverse scroller, whose
// offsets count from the newest message and so hold still when rows grow above the view.

/** The message row the reader sees at the top of the view, by element id, and its distance from the top. */
export type ScrollAnchor = { id: string; offset: number } | null;

// The direction comes from a static CSS rule, so it is read once per scroller: a computed-style read on
// every scroll event forced a style recalc of the whole conversation (#card-498).
const direction = new WeakMap<HTMLElement, boolean>();
function reverse(history: HTMLElement) {
  let reversed = direction.get(history);
  if (reversed === undefined) {
    reversed = getComputedStyle(history).flexDirection === "column-reverse";
    direction.set(history, reversed);
  }
  return reversed;
}

/** Whether the browser's scroll anchoring holds the rows in view (the scroller then runs from the top). */
export const anchors = (history: HTMLElement) => !reverse(history);

/** Whether the newest message's end is in view. */
export function atEnd(history: HTMLElement) {
  if (reverse(history)) return history.scrollTop >= -1;
  return history.scrollHeight - history.clientHeight - history.scrollTop <= 1;
}

/** Brings the newest message into view (no write when it is already there: a write stops a running scroll). */
export function toEnd(history: HTMLElement) {
  if (!atEnd(history)) history.scrollTop = reverse(history) ? 0 : history.scrollHeight;
}

/** The reading position, or null at the newest message (which it then follows). */
export function captureAnchor(history: HTMLElement): ScrollAnchor {
  if (atEnd(history)) return null;
  const top = history.getBoundingClientRect().top;
  const rows = history.querySelectorAll(":scope > .stream > [id]");
  // The first visible message may be thousands of rows into a paged conversation.
  let left = 0;
  let right = rows.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (rows[middle].getBoundingClientRect().bottom <= top) left = middle + 1;
    else right = middle;
  }
  const row = rows[left];
  return row ? { id: row.id, offset: row.getBoundingClientRect().top - top } : null;
}

export function restoreAnchor(history: HTMLElement, anchor: ScrollAnchor) {
  // by id: an event line folded into a group of events since is a new element inside that group's line
  const found = anchor && history.querySelector(`#${CSS.escape(anchor.id)}`);
  const row = found?.closest(".stream > [id]");
  if (!anchor || !row) return toEnd(history);
  const moved = row.getBoundingClientRect().top - history.getBoundingClientRect().top - anchor.offset;
  if (Math.abs(moved) >= 1) history.scrollTop += moved;
}
