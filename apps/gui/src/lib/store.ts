// App state: a small external store fed by the daemon's event stream.
import { useSyncExternalStore } from "react";

import { type Api, type Card, type DaemonEvent, type Group, type Member, type Message } from "./api";
/** Shared empty list for selectors (a stable reference keeps memoized values stable). */
export const EMPTY: never[] = [];

export type View = "chat" | "board" | "member";

export interface State {
  api: Api | null;
  error: string | null;
  connected: boolean | null;
  groupsLoaded: boolean;
  groups: Group[];
  active: number | null;
  view: View;
  /** Member shown on the member page. */
  focusMember: string | null;
  /** Card open in the detail sheet. */
  openCard: number | null;
  panelOpen: boolean;
  members: Record<number, Member[]>;
  messages: Record<number, Message[]>;
  cards: Record<number, Card[]>;
  /** Groups whose initial detail + message history have finished loading. */
  loaded: Record<number, boolean>;
  /** The message the composer is replying to, per group. */
  replyTo: Record<number, number | null>;
  /** Last message id the boss has seen, per group (persisted). */
  seen: Record<number, number>;
  /** Increments on daemon run events so open member pages refresh live. */
  runSeq: number;
}

const SEEN_KEY = "quattro.seen";
const loadSeen = (): Record<number, number> => {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) ?? "{}");
  } catch {
    return {};
  }
};

let state: State = {
  api: null,
  error: null,
  connected: null,
  groupsLoaded: false,
  groups: [],
  active: null,
  view: "chat",
  focusMember: null,
  openCard: null,
  panelOpen: true,
  members: {},
  messages: {},
  cards: {},
  loaded: {},
  replyTo: {},
  seen: loadSeen(),
  runSeq: 0,
};
const listeners = new Set<() => void>();

function set(patch: Partial<State> | ((s: State) => Partial<State>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  listeners.forEach((l) => l());
}

export const getState = () => state;

export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => select(state),
  );
}

/** Replaces or inserts by id, keeping id order. */
function upsert<T extends { id: number }>(list: T[] = [], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i >= 0) return list.map((x) => (x.id === item.id ? { ...x, ...item } : x));
  return [...list, item].sort((a, b) => a.id - b.id);
}

const sortMembers = (list: Member[]) => [...list].sort((a, b) => Number(b.is_lead) - Number(a.is_lead) || a.id - b.id);

function markSeen(groupId: number) {
  const g = state.groups.find((x) => x.id === groupId);
  const last = Math.max(g?.last_message_id ?? 0, ...(state.messages[groupId] ?? []).map((m) => m.id));
  if (!last || state.seen[groupId] === last) return;
  const seen = { ...state.seen, [groupId]: last };
  localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  set({ seen });
}

async function loadGroup(id: number) {
  const api = state.api!;
  const [detail, messages] = await Promise.all([api.group(id), api.messages(id)]);
  if (state.api !== api || !state.groups.some((g) => g.id === id)) return;
  set((s) => {
    const merged = mergeMessages(s.messages[id], messages);
    const lastId = merged[merged.length - 1]?.id ?? 0;
    return {
      members: { ...s.members, [id]: sortMembers(detail.members) },
      cards: { ...s.cards, [id]: detail.cards },
      messages: { ...s.messages, [id]: merged },
      loaded: { ...s.loaded, [id]: true },
      groups: s.groups.map((g) =>
        g.id === id
          ? {
              ...g,
              ...detail.group,
              last_message_id: Math.max(g.last_message_id ?? 0, lastId),
              waiting: waitingOnBoss(merged).length,
            }
          : g,
      ),
    };
  });
  if (state.active === id && !document.hidden) markSeen(id);
}

function mergeMessages(current: Message[] = [], incoming: Message[]) {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

export const actions = {
  start(api: Api) {
    set({ api, connected: null, error: null });
    const refresh = () => {
      void actions.reload().catch((e) => actions.fail(String(e.message)));
    };
    const close = api.events(applyEvent, (connected) => {
      const reconnect = connected && state.connected === false;
      set({ connected });
      if (reconnect) refresh();
    });
    refresh();
    return close;
  },

  async reload() {
    const api = state.api;
    if (!api) return;
    const groups = await api.groups();
    if (api !== state.api) return;
    const current = state.active;
    const active = groups.some((g) => g.id === current) ? current : (groups[0]?.id ?? null);
    set({ groups, groupsLoaded: true });
    if (active === null) set({ active: null, openCard: null, view: "chat" });
    else if (active === current) await loadGroup(active);
    else await actions.select(active);
  },

  async select(id: number) {
    set({ active: id, openCard: null, view: state.view === "member" ? "chat" : state.view });
    try {
      await loadGroup(id);
    } catch (e) {
      if (state.active === id) actions.fail(String((e as Error).message));
    }
  },

  /** User opened a group (rail, palette, new group): always land in its conversation. */
  open(id: number) {
    set({ view: "chat", focusMember: null });
    return actions.select(id);
  },

  setView(view: View, focusMember: string | null = null) {
    // switching views closes the task peek (it belongs to the view it was opened from)
    set({ view, focusMember, openCard: null });
  },
  openCard(id: number | null) {
    set((s) => ({ openCard: id, view: id !== null && s.view === "member" ? "chat" : s.view }));
  },
  /** Group settings live at the bottom of the side panel: open it and scroll there. */
  openSettings() {
    set({ view: "chat", openCard: null, focusMember: null, panelOpen: true });
    window.setTimeout(
      () => document.getElementById("group-settings")?.scrollIntoView({ behavior: "smooth", block: "start" }),
      400,
    );
  },
  togglePanel() {
    set((s) => ({ panelOpen: !s.panelOpen }));
  },
  reply(groupId: number, messageId: number | null) {
    set((s) => ({ replyTo: { ...s.replyTo, [groupId]: messageId } }));
  },

  async loadOlder(id: number) {
    const list = state.messages[id] ?? [];
    if (!list.length) return false;
    const older = await state.api!.messages(id, { before: list[0].id, limit: 100 });
    set((s) => ({ messages: { ...s.messages, [id]: mergeMessages(s.messages[id], older) } }));
    return older.length > 0;
  },

  fail(error: string | null) {
    set({ error });
  },
};

function applyEvent(e: DaemonEvent) {
  switch (e.kind) {
    case "group": {
      const hadNone = state.active === null;
      set((s) => ({ groups: upsert(s.groups, e.group) }));
      if (hadNone) void actions.select(e.group.id);
      break;
    }
    case "group_removed": {
      const wasActive = state.active === e.group_id;
      const next = wasActive ? (state.groups.find((g) => g.id !== e.group_id)?.id ?? null) : state.active;
      set((s) => {
        const { [e.group_id]: _m, ...messages } = s.messages;
        const { [e.group_id]: _mem, ...members } = s.members;
        const { [e.group_id]: _c, ...cards } = s.cards;
        const { [e.group_id]: _r, ...replyTo } = s.replyTo;
        const { [e.group_id]: _l, ...loaded } = s.loaded;
        const { [e.group_id]: _s, ...seen } = s.seen;
        localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
        return {
          groups: s.groups.filter((g) => g.id !== e.group_id),
          active: next,
          openCard: wasActive ? null : s.openCard,
          view: wasActive && (s.view === "member" || next === null) ? "chat" : s.view,
          focusMember: wasActive ? null : s.focusMember,
          messages,
          members,
          cards,
          replyTo,
          loaded,
          seen,
        };
      });
      if (wasActive && next !== null)
        void loadGroup(next).catch((err) => {
          if (state.active === next) actions.fail(String((err as Error).message));
        });
      break;
    }
    case "message": {
      const m = e.message;
      // an @boss (asks carry one too) draws the boss's eye; only asks wait for a decision
      const toBoss = m.kind !== "system" && m.mentions.includes("boss") && m.sender !== "boss";
      set((s) => {
        const loaded = s.messages[e.group_id];
        const list = upsert(loaded, m);
        const waiting = (g: Group) =>
          loaded
            ? waitingOnBoss(list).length
            : m.sender === "boss" && m.reply_to == null
              ? 0
              : (g.waiting ?? 0) + (m.kind === "ask" ? 1 : 0);
        return {
          messages: { ...s.messages, [e.group_id]: list },
          // Rail: newest id for unread, newest @boss for the "@" badge, open asks for the count.
          groups: s.groups.map((g) =>
            g.id !== e.group_id || m.id <= (g.last_message_id ?? 0)
              ? g
              : {
                  ...g,
                  last_message_id: m.id,
                  last_mention_id: toBoss ? m.id : g.last_mention_id,
                  waiting: waiting(g),
                },
          ),
        };
      });
      if (state.active === e.group_id && !document.hidden) markSeen(e.group_id);
      if (toBoss && (document.hidden || state.active !== e.group_id)) void notify(e.group_id, m);
      break;
    }
    case "member":
      set((s) => ({ members: { ...s.members, [e.group_id]: sortMembers(upsert(s.members[e.group_id], e.member)) } }));
      break;
    case "member_removed":
      set((s) => ({
        members: { ...s.members, [e.group_id]: (s.members[e.group_id] ?? []).filter((m) => m.name !== e.name) },
      }));
      break;
    case "card":
      set((s) => ({ cards: { ...s.cards, [e.group_id]: upsert(s.cards[e.group_id], e.card) } }));
      break;
    case "run":
      set((s) => ({ runSeq: s.runSeq + 1 }));
      break;
  }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.active !== null) markSeen(state.active);
});

async function notify(groupId: number, m: Message) {
  if (!("__TAURI_INTERNALS__" in window)) return;
  const n = await import("@tauri-apps/plugin-notification");
  if (!(await n.isPermissionGranted()) && (await n.requestPermission()) !== "granted") return;
  const group = state.groups.find((g) => g.id === groupId)?.name ?? "Quattro";
  n.sendNotification({ title: `${m.sender} · ${group}`, body: m.text.slice(0, 200) });
}

// ------------------------------------------------------------------ derived

/** Open decision requests (`quattro ask`). The boss answers one by replying to it, or with a
 * plain message after it; a reply to some other message leaves it open. (Mirrors the daemon.) */
export function waitingOnBoss(messages: Message[]): Message[] {
  const open = new Map<number, Message>();
  for (const m of messages) {
    if (m.kind === "ask") open.set(m.id, m);
    else if (m.sender === "boss") {
      if (m.reply_to == null) open.clear();
      else open.delete(m.reply_to);
    }
  }
  return [...open.values()];
}

/** Members answering the boss's latest message who have not spoken since ("XXX 正在输入"). */
export function typingFor(messages: Message[], members: Member[]): string[] {
  const boss = [...messages].reverse().find((m) => m.sender === "boss");
  if (!boss) return [];
  let woken = boss.mentions.filter((n) => n !== "boss" && n !== "all");
  if (boss.mentions.includes("all")) woken = members.map((m) => m.name);
  if (boss.reply_to) {
    const author = messages.find((m) => m.id === boss.reply_to)?.sender;
    if (author && author !== "boss" && !woken.includes(author)) woken.push(author);
  }
  if (!woken.length) woken = members.filter((m) => m.is_lead).map((m) => m.name);
  const spoke = new Set(messages.filter((m) => m.id > boss.id).map((m) => m.sender));
  return woken.filter((n) => !spoke.has(n) && members.find((m) => m.name === n)?.status === "working");
}
