// Shared keyboard roving-focus helpers for the Main thread card and thread rows.

/** Moves the focus to the row above or below in the same list, or to its first or last (±Infinity). */
export function stepThreadRow(row: HTMLElement, by: number) {
  const pane = row.closest(".thread-pane, .thread-pop");
  const rows = Array.from(pane?.querySelectorAll<HTMLElement>(".hq-card, .thread-row") ?? []);
  const next = Number.isFinite(by) ? rows[rows.indexOf(row) + by] : by < 0 ? rows[0] : rows[rows.length - 1];
  next?.focus();
}

export const THREAD_STEP_KEYS: Record<string, number> = {
  ArrowDown: 1,
  ArrowUp: -1,
  Home: -Infinity,
  End: Infinity,
};
