import { type Api, errorText } from "../api";
import { atWindow } from "../attention";
import { pruneDecisionDrafts } from "../decisionDrafts";
import { mainOf, projectOf } from "../threads";
import { refreshChanges } from "./changes";
import { joinPage } from "./history";
import { keepBodies, readMembers, whole } from "./merge";
import { panelFor } from "./panel";
import { groupChanges } from "./selectors";
import { CACHED_VIEWS, failReading, saveClosings, SEEN_KEY, set, state } from "./state";
import { bumpAskVersion, cardsRead, currentAskVersion, readingCards, withChanges } from "./tasks";

/** Whether the conversation is the one on the screen. */
export const reading = (id: number) => state.active === id;

/** The boss looks at the group (it shows in the focused window): what waited there is seen. */
export function lookedAt(groupId: number) {
  if (state.attention[groupId] && atWindow()) set((s) => ({ attention: { ...s.attention, [groupId]: 0 } }));
}

export function closingRead(groupId: number, at: string) {
  const { closings } = state;
  if (closings.read[groupId] !== at) saveClosings({ ...closings, read: { ...closings.read, [groupId]: at } });
}

export function markSeen(groupId: number) {
  lookedAt(groupId);
  if (state.unread[groupId]) set((s) => ({ unread: { ...s.unread, [groupId]: 0 } }));
  const g = state.groups.find((x) => x.id === groupId);
  if (g?.closed_at) closingRead(groupId, g.closed_at);
  const last = Math.max(g?.last_message_id ?? 0, ...(state.messages[groupId] ?? []).map((m) => m.id));
  if (!last || state.seen[groupId] === last) return;
  const seen = { ...state.seen, [groupId]: last };
  localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  set({ seen });
}

// Focusing a rail row and opening it share one snapshot, including on the first visit.
/** The project whose changes were read when it was opened. */
let changesOf: number | null = null;
export const groupReads = new WeakMap<Api, Map<number, Promise<void>>>();

export async function loadGroup(id: number, prepare = false) {
  const api = state.api!;
  let reads = groupReads.get(api);
  if (!reads) {
    reads = new Map();
    groupReads.set(api, reads);
  }
  const request = reads.get(id) ?? readGroup(api, id);
  reads.set(id, request);
  const forget = () => {
    if (reads.get(id) === request) reads.delete(id);
  };
  try {
    await request;
  } catch (err) {
    forget();
    throw err;
  }
  if (prepare) {
    // Allow a click just after the hover read completed to consume it, too.
    window.setTimeout(forget, 2000);
  } else {
    forget();
    if (state.api === api && state.active === id) {
      if (!document.hidden && reading(id)) markSeen(id);
      // (a thread's changes are its project's, and the events keep those up to date)
      const project = mainOf(state.groups, id);
      if (changesOf !== project || !groupChanges(state, id)) void refreshChanges(id, false);
      changesOf = project;
    }
  }
}

async function readGroup(api: Api, id: number) {
  const reads = groupReads.get(api);
  const group = state.groups.find((g) => g.id === id);
  const roster = group?.draft ? projectOf(group) : id;
  const before = state.members[roster];
  const askSeq = currentAskVersion(id);
  const { read: detail, changes } = await readingCards(() => api.conversation(id, !!group?.conversation_snapshot));
  if (group?.draft) detail.cards = detail.messages = detail.asks = [];
  const { messages, asks } = detail;
  if (state.api !== api || groupReads.get(api) !== reads || !state.groups.some((g) => g.id === id)) return;
  cardsRead(api, id);
  const freshAsks = currentAskVersion(id) === askSeq;
  if (freshAsks) {
    bumpAskVersion(id);
    pruneDecisionDrafts(
      id,
      asks.map((m) => m.id),
    );
  }
  set((s) => {
    const merged = joinPage(id, s.messages[id], messages);
    const lastId = merged[merged.length - 1]?.id ?? 0;
    return {
      members: { ...s.members, [roster]: readMembers(detail.members, before, s.members[roster]) },
      cards: { ...s.cards, [id]: keepBodies(s.cards[id], withChanges(id, detail.cards, changes)) },
      messages: { ...s.messages, [id]: merged },
      ...(freshAsks && { asks: { ...s.asks, [id]: asks } }),
      loaded: { ...s.loaded, [id]: true },
      groups: s.groups.map((g) =>
        g.id === id
          ? {
              ...g,
              ...(!g.draft && whole(detail.group)),
              last_message_id: Math.max(g.last_message_id ?? 0, lastId),
              waiting: freshAsks ? asks.length : g.waiting,
            }
          : g,
      ),
    };
  });
}

export async function prepareGroup(id: number) {
  if (!state.api || state.active === id || state.connected === false) return;
  const api = state.api;
  if (!state.loaded[id]) await loadGroup(id, true).catch(() => {}); // Selection retries a failed speculative read.
  // Mount a hidden view once it has data (one opened before may have left the kept ones). A click
  // during the read has already mounted it.
  if (state.api === api && state.loaded[id] && state.active !== id && state.preparedChats[0] !== id)
    set((s) => ({
      preparedChats: [id, ...s.preparedChats.filter((x) => x !== id)].slice(0, CACHED_VIEWS - 1),
    }));
}

export async function select(id: number) {
  set({
    active: id,
    preparedChats: state.preparedChats.filter((prepared) => prepared !== id),
    openCard: null,
    taskDetail: null,
    taskFrom: null,
  });
  panelFor(id);
  try {
    await loadGroup(id);
  } catch (e) {
    if (state.active === id) failReading(id, errorText(e));
  }
}
