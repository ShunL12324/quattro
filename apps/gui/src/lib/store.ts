// App state: a small external store fed by the daemon's event stream.
import { useSyncExternalStore } from "react";

import {
  type Api,
  type Card,
  type CardStatus,
  type ChangeRoot,
  type DaemonEvent,
  type Group,
  type ImStatus,
  type Member,
  type Message,
  type Turn,
} from "./api";
import { followAppLanguage, syncImLang } from "./im";
/** Shared empty list for selectors (a stable reference keeps memoized values stable). */
export const EMPTY: never[] = [];

export type View = "chat" | "member";
/** The side panel's tabs: what used to be the board, the changes sheet and the settings. */
export type PanelTab = "tasks" | "changes" | "files" | "settings";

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
  /** The side panel's open tab. */
  panelTab: PanelTab;
  /** The panel shows a detail (a task, a diff, a file) and is wider for it. */
  panelWide: boolean;
  /** The card just pointed at (from a chat chip or the palette): scrolled to and briefly marked. */
  openCard: number | null;
  /** Cards unfolded in the 任务 tab. */
  cardsOpen: number[];
  /** Which stages of the 任务 tab are unfolded (persisted). */
  stagesOpen: Record<CardStatus, boolean>;
  /** How many finished cards the 已完成 stage shows (more on request). */
  doneShown: number;
  /** A run to show in the 改动 tab (from a message's 本轮改动 chip). */
  changesRun: number | null;
  changes: Record<number, { cwd: string; roots: ChangeRoot[]; turns: Turn[] }>;
  /** A file of that run to open straight away (a turn that changed one file). */
  changesFile: string | null;
  /** Bumped on every request to show changes, so a new request starts from a fresh list. */
  changesSeq: number;
  /** Open the newest run's log when the member page loads (from a failure notice). */
  openLatestRun: boolean;
  panelOpen: boolean;
  /** The new-group dialog is open (one instance for the rail, palette, empty state and ⌘N). */
  creating: boolean;
  /** The app settings dialog is open. */
  appSettings: boolean;
  members: Record<number, Member[]>;
  messages: Record<number, Message[]>;
  /** Open decisions per group, as the daemon counts them (the panel list and the highlights). */
  asks: Record<number, Message[]>;
  cards: Record<number, Card[]>;
  /** Groups whose initial detail + message history have finished loading. */
  loaded: Record<number, boolean>;
  /** The message the composer is replying to, per group. */
  replyTo: Record<number, number | null>;
  /** What the composer holds but has not sent, per group: kept while the boss looks elsewhere
   *  (another group, a member's page) and while the chat view is not shown. */
  drafts: Record<number, Draft>;
  /** Last message id the boss has seen, per group (persisted). */
  seen: Record<number, number>;
  /** Messages from others since `seen`, per group (the rail's count; 100 means 99+). */
  unread: Record<number, number>;
  /** Increments on daemon run events so open member pages refresh live. */
  runSeq: number;
  /** The daemon is handing over to a newer one (after an update). */
  draining: boolean;
  /** IM channels (WeChat …): login, push window, groups on them. */
  im: ImStatus[];
  /** A member just brought back: its seat in the member grid eases in. */
  arrived: number | null;
  /** The images open in the built-in viewer, and which one shows first (seq: a fresh viewer each time). */
  viewer: { images: ViewerImage[]; index: number; seq: number } | null;
}

/** A file attached in the composer: uploading, uploaded (path) or failed (error). */
export interface Upload {
  id: number;
  name: string;
  size: number;
  image: boolean;
  /** Local object URL of an image, for its thumbnail (revoked when the file leaves the draft). */
  preview?: string;
  path?: string;
  error?: string;
}

export interface Draft {
  text: string;
  files: Upload[];
}

const NO_DRAFT: Draft = { text: "", files: [] };

/** An image the viewer can show; `open` hands it to the system's app (offered as a button). */
export interface ViewerImage {
  src: string;
  name: string;
  open?: () => void;
}

const SEEN_KEY = "quattro.seen";
const STAGES_KEY = "quattro.stagesOpen";
/** 已完成 shows this many finished cards at a time. */
export const DONE_PAGE = 10;
const loadStages = (): Record<CardStatus, boolean> => {
  const fallback = { todo: true, doing: true, done: false };
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem(STAGES_KEY) ?? "{}") };
  } catch {
    return fallback;
  }
};

/** A stage's cards in the order the 任务 tab shows them: flagged first, then newest; finished ones by when they finished. */
export function stageCards(cards: Card[], status: CardStatus): Card[] {
  // subtasks sit inside their parent, not in a stage of their own
  const ids = new Set(cards.map((c) => c.id));
  const list = cards.filter((c) => c.status === status && !(c.parent && ids.has(c.parent)));
  return status === "done"
    ? list.sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id - a.id)
    : list.sort((a, b) => b.flags.length - a.flags.length || b.id - a.id);
}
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
  panelTab: "tasks",
  panelWide: false,
  openCard: null,
  cardsOpen: [],
  stagesOpen: loadStages(),
  doneShown: DONE_PAGE,
  changes: {},
  changesRun: null,
  changesFile: null,
  changesSeq: 0,
  openLatestRun: false,
  panelOpen: true,
  creating: false,
  appSettings: false,
  members: {},
  messages: {},
  asks: {},
  cards: {},
  loaded: {},
  replyTo: {},
  drafts: {},
  seen: loadSeen(),
  unread: {},
  runSeq: 0,
  draining: false,
  im: [],
  viewer: null,
  arrived: null,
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

/** Unread counts at most this far back (the rail shows 99+ beyond it). */
const UNREAD_CAP = 100;

/** Counts each group's unread messages from others since the boss last saw it. */
async function countUnread(api: Api, groups: Group[]) {
  const from = state.seen;
  const counts = await Promise.all(
    groups.map(async (g) => {
      const seen = from[g.id] ?? 0;
      if ((g.last_message_id ?? 0) <= seen) return [g.id, 0] as const;
      const list = await api.messages(g.id, { after: seen, limit: UNREAD_CAP }).catch(() => []);
      return [g.id, list.filter((m) => m.sender !== "boss").length] as const;
    }),
  );
  if (api !== state.api) return;
  // a group read meanwhile stays read
  set((s) => ({
    unread: Object.fromEntries(counts.map(([id, n]) => [id, s.seen[id] !== from[id] ? 0 : n])),
  }));
}

function markSeen(groupId: number) {
  if (state.unread[groupId]) set((s) => ({ unread: { ...s.unread, [groupId]: 0 } }));
  const g = state.groups.find((x) => x.id === groupId);
  const last = Math.max(g?.last_message_id ?? 0, ...(state.messages[groupId] ?? []).map((m) => m.id));
  if (!last || state.seen[groupId] === last) return;
  const seen = { ...state.seen, [groupId]: last };
  localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
  set({ seen });
}

/** Re-reads a group's open decisions (after a decision or a boss message lands). */
async function refreshAsks(id: number) {
  const api = state.api;
  if (!api) return;
  const asks = await api.asks(id);
  if (state.api !== api) return;
  set((s) => ({
    asks: { ...s.asks, [id]: asks },
    groups: s.groups.map((g) => (g.id === id ? { ...g, waiting: asks.length } : g)),
  }));
}

export function groupChanges(s: State, id: number | null) {
  if (id === null) return undefined;
  const cached = s.changes[id];
  return cached && s.groups.find((g) => g.id === id)?.cwd === cached.cwd ? cached : undefined;
}

// Ignore out-of-order responses when a later open, turn completion or folder change starts a refresh.
const changesRequests = new Map<number, symbol>();
async function refreshChanges(id: number) {
  const api = state.api;
  const cwd = state.groups.find((g) => g.id === id)?.cwd;
  if (!api || !cwd) return;
  const token = Symbol();
  changesRequests.set(id, token);
  const current = () =>
    changesRequests.get(id) === token && state.api === api && state.groups.find((g) => g.id === id)?.cwd === cwd;
  const save = (roots: ChangeRoot[], turns: Turn[]) => {
    if (current()) set((s) => ({ changes: { ...s.changes, [id]: { cwd, roots, turns: roots.length ? turns : [] } } }));
  };
  try {
    let result = await api.changes(id, !!groupChanges(state, id));
    if (!current()) return;
    const previous = groupChanges(state, id)?.turns ?? [];
    save(result.roots, previous);
    if (result.stale) {
      result = await api.changes(id, true);
      if (!current()) return;
      save(result.roots, previous);
    }
    if (result.roots.length) save(result.roots, await api.turns(id));
  } catch (e) {
    if (current() && state.active === id) actions.fail(String((e as Error).message));
  } finally {
    if (changesRequests.get(id) === token) changesRequests.delete(id);
  }
}

async function loadGroup(id: number) {
  const api = state.api!;
  void refreshChanges(id);
  const [detail, messages, asks] = await Promise.all([api.group(id), api.messages(id), api.asks(id)]);
  if (state.api !== api || !state.groups.some((g) => g.id === id)) return;
  set((s) => {
    const merged = mergeMessages(s.messages[id], messages);
    const lastId = merged[merged.length - 1]?.id ?? 0;
    return {
      members: { ...s.members, [id]: sortMembers(detail.members) },
      cards: { ...s.cards, [id]: detail.cards },
      messages: { ...s.messages, [id]: merged },
      asks: { ...s.asks, [id]: asks },
      loaded: { ...s.loaded, [id]: true },
      groups: s.groups.map((g) =>
        g.id === id
          ? {
              ...g,
              ...detail.group,
              last_message_id: Math.max(g.last_message_id ?? 0, lastId),
              waiting: asks.length,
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
    set({ api, changes: {}, connected: null, error: null });
    followAppLanguage();
    const refresh = () => {
      void actions.reload().catch((e) => actions.fail(String(e.message)));
      // a daemon that started handing over before this connection (the app asked it at launch)
      void api.health().then(
        (h) => api === state.api && set({ draining: !!h.draining }),
        () => undefined,
      );
      // the IM channels, and the app's language for what they say
      void api.im().then(
        (im) => {
          if (api !== state.api) return;
          set({ im });
          syncImLang(api);
        },
        () => undefined,
      );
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
    void countUnread(api, groups);
    if (active === null) set({ active: null, openCard: null, view: "chat" });
    else if (active === current) await loadGroup(active);
    else await actions.select(active);
  },

  async select(id: number) {
    set({
      active: id,
      openCard: null,
      cardsOpen: [],
      doneShown: DONE_PAGE,
      panelWide: false,
      changesRun: null,
      changesFile: null,
    });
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
    set({ view, focusMember });
  },
  /** A tab of the side panel, shown (the conversation is where the panel lives). */
  showTab(tab: PanelTab) {
    if (tab === "changes" && state.active !== null) void refreshChanges(state.active);
    set({ view: "chat", focusMember: null, panelOpen: true, panelTab: tab });
  },
  /** Shows a card in the 任务 tab: its stage and the card unfolded, scrolled to and briefly marked. */
  openCard(id: number) {
    const cards = state.active === null ? [] : (state.cards[state.active] ?? []);
    const card = cards.find((c) => c.id === id);
    if (!card) return;
    actions.showTab("tasks");
    // a subtask is shown inside its parent, in the parent's stage
    const top = cards.find((c) => c.id === card.parent) ?? card;
    const index = stageCards(cards, top.status).findIndex((c) => c.id === top.id);
    actions.setStageOpen(top.status, true);
    set((s) => ({
      openCard: id,
      cardsOpen: s.cardsOpen.includes(id) ? s.cardsOpen : [...s.cardsOpen, id],
      doneShown:
        top.status === "done" ? Math.max(s.doneShown, Math.ceil((index + 1) / DONE_PAGE) * DONE_PAGE) : s.doneShown,
    }));
    setTimeout(() => {
      if (state.openCard === id) set({ openCard: null });
    }, 1800);
  },
  toggleCard(id: number) {
    set((s) => ({ cardsOpen: s.cardsOpen.includes(id) ? s.cardsOpen.filter((x) => x !== id) : [...s.cardsOpen, id] }));
  },
  setStageOpen(status: CardStatus, open: boolean) {
    if (state.stagesOpen[status] === open) return;
    const stagesOpen = { ...state.stagesOpen, [status]: open };
    localStorage.setItem(STAGES_KEY, JSON.stringify(stagesOpen));
    set({ stagesOpen });
  },
  showMoreDone() {
    set((s) => ({ doneShown: s.doneShown + DONE_PAGE }));
  },
  openSettings() {
    actions.showTab("settings");
  },
  /** A detail (task, diff, file) widens the panel while it is open. */
  setPanelWide(wide: boolean) {
    if (state.panelWide !== wide) set({ panelWide: wide });
  },
  appSettings(open: boolean) {
    set({ appSettings: open });
  },
  newGroup(open: boolean) {
    set({ creating: open });
  },
  /** The 改动 tab, at a turn (and one of its files) when given. */
  showChanges(run: number | null = null, file: string | null = null) {
    actions.showTab("changes");
    set((s) => ({ changesRun: run, changesFile: file, changesSeq: s.changesSeq + 1 }));
  },
  /** A member's page with its newest run's log open (the failure notice's 看日志). */
  showMemberLog(name: string) {
    set({ view: "member", focusMember: name, openLatestRun: true });
  },
  latestRunShown() {
    set({ openLatestRun: false });
  },
  togglePanel() {
    set((s) => ({ panelOpen: !s.panelOpen }));
  },
  reply(groupId: number, messageId: number | null) {
    set((s) => ({ replyTo: { ...s.replyTo, [groupId]: messageId } }));
  },
  /** Changes a group's composer draft; thumbnails of files that leave it are released. */
  draft(groupId: number, patch: Partial<Draft> | ((d: Draft) => Partial<Draft>)) {
    const before = draftOf(groupId);
    const next = { ...before, ...(typeof patch === "function" ? patch(before) : patch) };
    // a file still there as an updated copy (uploaded, failed) keeps its thumbnail
    for (const f of before.files)
      if (f.preview && !next.files.some((k) => k.preview === f.preview)) URL.revokeObjectURL(f.preview);
    set((s) => ({ drafts: { ...s.drafts, [groupId]: next } }));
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
  /** Brings a former member back (same seat, settings and memory); errors are shown. */
  async rejoin(groupId: number, memberId: number) {
    try {
      await state.api!.rejoin(groupId, memberId);
      set({ arrived: memberId });
      setTimeout(() => state.arrived === memberId && set({ arrived: null }), 1200);
      return true;
    } catch (e) {
      actions.fail(String((e as Error).message));
      return false;
    }
  },
  /** Opens the built-in viewer on `images[index]` (null closes it). */
  viewImages(images: ViewerImage[] | null, index = 0) {
    set((s) => ({ viewer: images?.length ? { images, index, seq: (s.viewer?.seq ?? 0) + 1 } : null }));
  },
};

const draftOf = (groupId: number): Draft => state.drafts[groupId] ?? NO_DRAFT;

function applyEvent(e: DaemonEvent) {
  switch (e.kind) {
    case "group": {
      const hadNone = state.active === null;
      const cwd = state.groups.find((g) => g.id === e.group.id)?.cwd;
      set((s) => ({ groups: upsert(s.groups, e.group) }));
      if (hadNone) void actions.select(e.group.id);
      else if (state.active === e.group.id && cwd !== e.group.cwd) void refreshChanges(e.group.id);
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
        const { [e.group_id]: gone, ...drafts } = s.drafts;
        for (const f of gone?.files ?? []) if (f.preview) URL.revokeObjectURL(f.preview);
        const { [e.group_id]: _chg, ...changes } = s.changes;
        const { [e.group_id]: _l, ...loaded } = s.loaded;
        const { [e.group_id]: _s, ...seen } = s.seen;
        localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
        return {
          groups: s.groups.filter((g) => g.id !== e.group_id),
          active: next,
          openCard: wasActive ? null : s.openCard,
          panelWide: wasActive ? false : s.panelWide,
          view: wasActive && (s.view === "member" || next === null) ? "chat" : s.view,
          focusMember: wasActive ? null : s.focusMember,
          changes,
          messages,
          members,
          cards,
          replyTo,
          drafts,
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
        const fresh = m.id > (s.groups.find((g) => g.id === e.group_id)?.last_message_id ?? 0);
        return {
          messages: { ...s.messages, [e.group_id]: list },
          unread:
            fresh && m.sender !== "boss"
              ? { ...s.unread, [e.group_id]: Math.min((s.unread[e.group_id] ?? 0) + 1, UNREAD_CAP) }
              : s.unread,
          // Rail: newest id for unread, newest @boss for the "@" badge, open asks for the count.
          groups: s.groups.map((g) =>
            g.id !== e.group_id || m.id <= (g.last_message_id ?? 0)
              ? g
              : {
                  ...g,
                  last_message_id: m.id,
                  last_mention_id: toBoss ? m.id : g.last_mention_id,
                },
          ),
        };
      });
      // a new decision, or the boss speaking (which may answer some), changes what is open
      if (m.kind === "ask" || m.sender === "boss") void refreshAsks(e.group_id).catch(() => {});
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
      if (state.active === e.group_id && e.run.ended_at) void refreshChanges(e.group_id);
      set((s) => ({ runSeq: s.runSeq + 1 }));
      break;
    case "draining":
      set({ draining: true });
      break;
    case "im":
      set({ im: e.channels });
      break;
  }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.active !== null) {
    markSeen(state.active);
    void refreshChanges(state.active);
  }
});

async function notify(groupId: number, m: Message) {
  if (!("__TAURI_INTERNALS__" in window)) return;
  const n = await import("@tauri-apps/plugin-notification");
  if (!(await n.isPermissionGranted()) && (await n.requestPermission()) !== "granted") return;
  const group = state.groups.find((g) => g.id === groupId)?.name ?? "Quattro";
  n.sendNotification({ title: `${m.sender} · ${group}`, body: m.text.slice(0, 200) });
}

// ------------------------------------------------------------------ derived

/** Members at work right now, the lead first (the typing row shows them and their current step). */
export function workingMembers(members: Member[]): Member[] {
  return members.filter((m) => m.status === "working").sort((a, b) => Number(b.is_lead) - Number(a.is_lead));
}
