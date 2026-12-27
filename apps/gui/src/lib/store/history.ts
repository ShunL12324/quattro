import type { Message } from "../api";
import { mergeMessages } from "./merge";
import { set, state } from "./state";

// A live event after reconnect can advance the tail past a hole in the cached history.
// Remember the last continuous tail until a fresh page has joined it, even across repeated outages.
export const unjoined = new Map<number, number>();
export function rememberTails(host?: number) {
  for (const { id, host: source } of state.groups) {
    const list = state.messages[id];
    if ((host === undefined || source === host) && list?.length && !unjoined.has(id))
      unjoined.set(id, list[list.length - 1].id);
  }
}

/** The newest messages as the daemon sends them on (re)loading a group (api.messages' default). */
const PAGE = 200;

/**
 * The cached list joined with a newly loaded newest page. A full page that starts after the last
 * cached message may leave out messages between them (more than a page arrived while disconnected):
 * the page then replaces the list, so it stays one continuous run that "older" pages back from.
 */
export function joinPage(id: number, current: Message[] = [], page: Message[]) {
  const last = unjoined.get(id) ?? current[current.length - 1]?.id ?? 0;
  unjoined.delete(id);
  if (page.length >= PAGE && page[0].id > last) {
    // Drop reads anchored to the old page, but keep events newer than the response.
    olderInFlight.delete(id);
    return page.concat(current.filter((m) => m.id > page[page.length - 1].id));
  }
  return mergeMessages(current, page);
}

/** Loads older pages until message `messageId` is in the list (a related message far back).
 *  Shares any in-flight `loadOlder` for the same group and stops as soon as `alive()` turns false. */
export async function loadThrough(id: number, messageId: number, alive: () => boolean = () => true) {
  while (alive() && state.active === id && (state.messages[id]?.[0]?.id ?? 0) > messageId) {
    const pending = olderInFlight.get(id);
    const more = pending ? await pending : await loadOlder(id, 1000);
    if (!more) return;
  }
}

export async function loadOlder(id: number, limit = 100) {
  const existing = olderInFlight.get(id);
  if (existing) return existing;
  const list = state.messages[id] ?? [];
  const api = state.api;
  if (!list.length || !api) return false;
  const request: Promise<boolean> = api
    .messages(id, { before: list[0].id, limit })
    .then((older) => {
      if (
        !older.length ||
        state.api !== api ||
        olderInFlight.get(id) !== request ||
        !state.groups.some((g) => g.id === id)
      )
        return false;
      set((s) => ({ messages: { ...s.messages, [id]: mergeMessages(s.messages[id], older) } }));
      return true;
    })
    .finally(() => {
      if (olderInFlight.get(id) === request) olderInFlight.delete(id);
    });
  olderInFlight.set(id, request);
  return request;
}

/** At most one in-flight `loadOlder` page request per group, shared by concurrent `loadThrough` callers. */
export const olderInFlight = new Map<number, Promise<boolean>>();
