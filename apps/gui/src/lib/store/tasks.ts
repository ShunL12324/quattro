import { errorText } from "../api";
import { pruneDecisionDrafts } from "../decisionDrafts";
import { keepBodies } from "./merge";
import { fail, set, state } from "./state";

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

async function loadCards(ids: number[]) {
  const { api, cards: before } = state;
  if (!api || !ids.length) return;
  try {
    const read = await Promise.all(ids.map(api.cards));
    if (state.api !== api) return;
    set((s) => ({
      cards: {
        ...s.cards,
        ...Object.fromEntries(
          ids.map((id, i) => [id, s.cards[id] === before[id] ? keepBodies(s.cards[id], read[i]) : s.cards[id]]),
        ),
      },
    }));
  } catch (e) {
    fail(errorText(e));
  }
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
  await loadCards(
    state.groups.filter((g) => g.project === project && g.closed_at && !state.cards[g.id]).map((g) => g.id),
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
