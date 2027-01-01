import { type Api, type Card, errorText, groupRef } from "../api";
import { pruneDecisionDrafts } from "../decisionDrafts";
import { keepBodies, upsert } from "./merge";
import { failReading, set, state } from "./state";

const askVersion = new Map<number, number>();

export function currentAskVersion(id: number): number {
  return askVersion.get(id) ?? 0;
}

export function bumpAskVersion(id: number): number {
  const next = (askVersion.get(id) ?? 0) + 1;
  askVersion.set(id, next);
  return next;
}

/** Re-reads a group's open decisions (after a decision or a boss message lands). */
export async function refreshAsks(id: number) {
  const api = state.api;
  if (!api) return;
  const seq = bumpAskVersion(id);
  const asks = await api.asks(id);
  if (state.api !== api || askVersion.get(id) !== seq || !state.groups.some((g) => g.id === id)) return;
  pruneDecisionDrafts(
    id,
    asks.map((m) => m.id),
  );
  set((s) => ({
    asks: { ...s.asks, [id]: asks },
    groups: s.groups.map((g) => (g.id === id ? { ...g, waiting: asks.length } : g)),
  }));
}

interface Change {
  chat: number;
  card: Card;
}
/** The changes to tasks that came in since each read under way began: a list it brings may be from before them. */
const underWay = new Set<Change[]>();

/** A task changed, or moved into `chat`. */
export function cardChanged(chat: number, card: Card) {
  for (const changes of underWay) changes.push({ chat, card });
}

/** Runs a read of tasks. `changes` are the ones since it began; give them to `withChanges` with each list. */
export async function readingCards<T>(read: () => Promise<T>): Promise<{ read: T; changes: Change[] }> {
  const changes: Change[] = [];
  underWay.add(changes);
  try {
    return { read: await read(), changes };
  } finally {
    underWay.delete(changes);
  }
}

/** A chat's tasks as read, with what changed meanwhile. A task moved away is not in them any more. */
export function withChanges(chat: number, read: Card[], changes: Change[]): Card[] {
  const { host } = groupRef(chat);
  return changes
    .filter((c) => groupRef(c.chat).host === host)
    .reduce((list, c) => (c.chat === chat ? upsert(list, c.card) : list.filter((card) => card.id !== c.card.id)), read);
}

/** The chats whose tasks were read as a whole. An event for one that was not leaves a list with only that task. */
const readWhole = new WeakMap<Api, Set<number>>();
export function cardsRead(api: Api, chat: number) {
  const chats = readWhole.get(api);
  if (chats) chats.add(chat);
  else readWhole.set(api, new Set([chat]));
}

async function loadCards(ids: number[]) {
  const { api, cards: before } = state;
  if (!api || !ids.length) return;
  // (a chat that cannot be read, such as one removed meanwhile, takes nothing from the others)
  const { read, changes } = await readingCards(() => Promise.allSettled(ids.map((id) => api.cards(id))));
  if (state.api !== api) return;
  set((s) => {
    const cards = { ...s.cards };
    ids.forEach((id, i) => {
      const list = read[i];
      // (a chat removed meanwhile stays removed; a list another read brought meanwhile is newer)
      if (list.status === "rejected" || !s.groups.some((g) => g.id === id)) return;
      cardsRead(api, id);
      if (s.cards[id] !== before[id] && !changes.length) return;
      cards[id] = keepBodies(s.cards[id], withChanges(id, list.value, changes));
    });
    return { cards };
  });
  read.forEach((list, i) => list.status === "rejected" && failReading(ids[i], errorText(list.reason)));
}

/** Reads the tasks of a project and of all its open threads. What changed while that was read is newer and stays. */
export async function loadProjectCards(project: number) {
  await loadCards(
    state.groups
      .filter((g) => g.id === project || (g.project === project && !g.closed_at && !g.draft))
      .map((g) => g.id),
  );
}

/** Reads the open questions to the boss of these chats. */
export async function loadAsks(ids: number[]) {
  // (one that cannot be read is without its words; it is answered in its thread)
  await Promise.allSettled(ids.map(refreshAsks));
}

/** The tasks of the project's closed threads, once: nothing changes there. */
export async function loadClosedCards(project: number) {
  const read = state.api && readWhole.get(state.api);
  await loadCards(
    state.groups.filter((g) => g.project === project && g.closed_at && !read?.has(g.id)).map((g) => g.id),
  );
}

/** Reads the body the group's list left out of a done card. */
export async function loadCardBody(groupId: number, id: number) {
  const card = await state.api!.card(groupId, id);
  set((s) => ({
    cards: {
      ...s.cards,
      // (a card that changed meanwhile came whole with its event)
      [groupId]: (s.cards[groupId] ?? []).map((c) =>
        c.id === id && c.body_left_out ? { ...c, body: card.body, body_left_out: false } : c,
      ),
    },
  }));
}
