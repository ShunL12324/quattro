// The part of a chat its view works with. A window open for days holds every message that came in; what the
// view does for each new one must not grow with them, so it goes by the newest part only, and by more of it
// as the reader goes back. The rest stays in the store.
import type { Message } from "../../lib/api";

/** At the newest message, a part with more rows than this is cut back to its last PART_ROWS. */
export const PART_MAX_ROWS = 400;
export const PART_ROWS = 200;
/** How many rows are left before the view when more comes in: well before the first is drawn, as the first
 *  rows change then (the day line goes, a run of events grows). */
export const PART_AHEAD = 100;
/** How many held messages come in at once when the reader goes back. */
export const PART_STEP = 1000;

/** Where the first message with this id or a later one is (messages are in the order of their ids). */
function indexFrom(messages: Message[], id: number): number {
  let low = 0;
  let high = messages.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (messages[mid].id < id) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function messageOf(messages: Message[], id: number): Message | undefined {
  const m = messages[indexFrom(messages, id)];
  return m?.id === id ? m : undefined;
}

/** The messages from `from` on; all of them for 0, or when none is left (the list was read anew). */
export function partFrom(messages: Message[], from: number): Message[] {
  const i = from ? indexFrom(messages, from) : 0;
  return i > 0 && i < messages.length ? messages.slice(i) : messages;
}

/** The start of a part that reaches PART_STEP messages further back; 0 once that is all of them. */
export function stepBack(messages: Message[], from: number): number {
  const i = indexFrom(messages, from) - PART_STEP;
  return i > 0 ? messages[i].id : 0;
}
