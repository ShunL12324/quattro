/** A null anchor follows the newest message in the reverse scroller. */
export type ScrollAnchor = { row: Element; offset: number } | null;

export function captureAnchor(history: HTMLElement): ScrollAnchor {
  if (history.scrollTop >= -1) return null;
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
  return row ? { row, offset: row.getBoundingClientRect().top - top } : null;
}

export function restoreAnchor(history: HTMLElement, anchor: ScrollAnchor) {
  if (anchor && history.contains(anchor.row)) {
    history.scrollTop += anchor.row.getBoundingClientRect().top - history.getBoundingClientRect().top - anchor.offset;
  } else {
    history.scrollTop = 0;
  }
}
