// App state: a small external store fed by the daemon's event stream.

import { useSyncExternalStore } from "react";
import type { Api, Card, DaemonEvent, Group, Member, Message } from "./api";

export type View = "chat" | "board" | "settings" | "member";

export interface State {
  api: Api | null;
  error: string | null;
  connected: boolean;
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
  /** The message the composer is replying to, per group. */
  replyTo: Record<number, number | null>;
  /** Last message id the boss has seen, per group (persisted). */
  seen: Record<number, number>;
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
  connected: false,
  groups: [],
  active: null,
  view: "chat",
  focusMember: null,
  openCard: null,
  panelOpen: true,
  members: {},
  messages: {},
  cards: {},
  replyTo: {},
  seen: loadSeen(),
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

export const actions = {
  async start(api: Api) {
    set({ api, error: null });
    api.events(applyEvent, (connected) => {
      const wasDown = !state.connected;
      set({ connected });
      // Fill whatever the stream missed while it was down.
      if (connected && wasDown) void actions.reload();
    });
    await actions.reload();
  },

  async reload() {
    const api = state.api;
    if (!api) return;
    const groups = await api.groups();
    const active = state.active && groups.some((g) => g.id === state.active) ? state.active : (groups[0]?.id ?? null);
    set({ groups });
    if (active !== null) await actions.select(active);
    else set({ active: null });
  },

  async select(id: number) {
    const api = state.api!;
    set({ active: id, openCard: null, view: state.view === "member" ? "chat" : state.view });
    const [detail, messages] = await Promise.all([api.group(id), api.messages(id)]);
    set((s) => ({
      members: { ...s.members, [id]: sortMembers(detail.members) },
      cards: { ...s.cards, [id]: detail.cards },
      messages: { ...s.messages, [id]: messages },
      groups: s.groups.map((g) => (g.id === id ? { ...g, ...detail.group } : g)),
    }));
    markSeen(id);
  },

  setView(view: View, focusMember: string | null = null) {
    set({ view, focusMember });
  },
  openCard(id: number | null) {
    set({ openCard: id });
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
    set((s) => ({ messages: { ...s.messages, [id]: [...older, ...(s.messages[id] ?? [])] } }));
    return older.length > 0;
  },

  fail(error: string | null) {
    set({ error });
  },
};

function applyEvent(e: DaemonEvent) {
  switch (e.kind) {
    case "group":
      set((s) => ({ groups: upsert(s.groups, e.group) }));
      break;
    case "group_removed":
      set((s) => ({
        groups: s.groups.filter((g) => g.id !== e.group_id),
        active: s.active === e.group_id ? (s.groups.find((g) => g.id !== e.group_id)?.id ?? null) : s.active,
      }));
      break;
    case "message": {
      const m = e.message;
      const toBoss = m.mentions.includes("boss") && m.sender !== "boss";
      set((s) => {
        const loaded = s.messages[e.group_id];
        return {
          messages: loaded ? { ...s.messages, [e.group_id]: upsert(loaded, m) } : s.messages,
          // Rail counts: newest id for unread; the boss speaking clears what waited on them.
          groups: s.groups.map((g) =>
            g.id !== e.group_id ? g : { ...g, last_message_id: m.id, waiting: m.sender === "boss" ? 0 : (g.waiting ?? 0) + (toBoss ? 1 : 0) },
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
      set((s) => ({ members: { ...s.members, [e.group_id]: (s.members[e.group_id] ?? []).filter((m) => m.name !== e.name) } }));
      break;
    case "card":
      set((s) => ({ cards: { ...s.cards, [e.group_id]: upsert(s.cards[e.group_id], e.card) } }));
      break;
    case "run":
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

/** Messages that wait on the boss: they mention @boss and came after the boss last spoke. */
export function waitingOnBoss(messages: Message[]): Message[] {
  let lastBoss = 0;
  for (const m of messages) if (m.sender === "boss") lastBoss = m.id;
  return messages.filter((m) => m.id > lastBoss && m.sender !== "boss" && m.mentions.includes("boss"));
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
