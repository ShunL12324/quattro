import { createContext, useSyncExternalStore } from "react";

import type {
  Api,
  Card,
  ChangeRoot,
  Group,
  ImStatus,
  Member,
  Message,
  Paused,
  QuotaSnapshot,
  RemoteHost,
  RemoteHostStatus,
  Run,
  Schedule,
  UsageSettings,
} from "../api";
import { PANEL_TABS, type PanelTab, type SettingsSection } from "../model/navigation";
import type { Closings, LastRead } from "../newResult";
import { loadSavedChatDrafts, saveChatDrafts } from "../savedDrafts";
import { type Stay, stays } from "../threads";
import { EMPTY, type Teammate } from "./selectors";

export const CACHED_VIEWS = 4;
/** Inline attachments in a retained chat belong to its group even while another is open. */
// eslint-disable-next-line @eslint-react/naming-convention-context-name -- exported as ChatGroup across features; renaming touches folders outside this task
export const ChatGroup = createContext<number | null>(null);

/** The unfolded task whose row something stands in: a link to another task leads back to it. */
export const InTaskContext = createContext<number | null>(null);

export interface State {
  api: Api | null;
  error: string | null;
  connected: boolean | null;
  groupsLoaded: boolean;
  groups: Group[];
  active: number | null;
  /** The member whose window is open, and the thread whose step and runs it shows. */
  member: { name: string; group: number } | null;
  /** The side panel's open tab. */
  panelTab: PanelTab;
  /** Which views of the side panel are on (persisted, with the tab): one, or several under each other. */
  panelViews: Record<PanelView, boolean>;
  /** The tasks as a list or as the map (persisted). */
  taskViews: Record<"main" | "thread", TaskView>;
  /** The card just pointed at: scrolled to and briefly marked in the list. */
  openCard: number | null;
  /** Bumped on every request to show changes, so a new request starts from a fresh list. */
  changesSeq: number;
  /** The card whose row is unfolded in the list. */
  taskDetail: number | null;
  /** The card a link in its row led from to the unfolded one. */
  taskFrom: number | null;
  /** Each group's changes: its roots, how many more the daemon left out (it lists 30), and whether
   *  it is still reading the others (the first time). `error`: why the last read failed; what was there stays. */
  changes: Record<number, { cwd: string; roots: ChangeRoot[]; hidden: number; partial: boolean; error?: unknown }>;
  /** The run whose log opens with the member's window (from a failure notice). */
  runToOpen: number | "latest" | null;
  panelOpen: boolean;
  /** The window is too narrow for the panel beside the conversation: open, it lies over it. */
  panelOver: boolean;
  /** Threads in which the boss folded the panel (true) or opened it (false), persisted. */
  panelFolds: Record<number, boolean>;
  /** What the panel showed before one of the project's places took it, and whether it was open. */
  wayBack: { panelViews: Record<PanelView, boolean>; panelTab: PanelTab; panelOpen: boolean } | null;
  /** The new-group dialog is open (one instance for the rail, palette, empty state and ⌘N). */
  creating: boolean;
  /** The app settings dialog is open. */
  appSettings: SettingsSection | null;
  members: Record<number, Member[]>;
  messages: Record<number, Message[]>;
  /** Open decisions per group, as the daemon counts them (the panel list and the highlights). */
  asks: Record<number, Message[]>;
  cards: Record<number, Card[]>;
  /** Groups whose initial detail + message history have finished loading. */
  loaded: Record<number, boolean>;
  /** Local conversations prepared during idle time or on rail focus. */
  preparedChats: number[];
  /** The message the composer is replying to, per group. */
  replyTo: Record<number, number | null>;
  /** What the composer holds but has not sent, per group: kept while the boss looks elsewhere
   *  (another group, a member's page) and while the chat view is not shown. */
  drafts: Record<number, Draft>;
  /** The boss's messages on their way to the daemon, by group: the conversation shows them at once. */
  sending: Record<number, Message[]>;
  /** Last message id the boss has seen, per group (persisted). */
  seen: Record<number, number>;
  /** The closings the boss has read (persisted), and which were there before. */
  closings: Closings;
  /** The open chat, as it was when the boss came to it. */
  stay: Stay | null;
  /** Messages from others since `seen`, per group (the rail's count; 100 means 99+). */
  unread: Record<number, number>;
  /** Messages the notification level lets through that came while the boss was elsewhere (the
   *  window not focused, or another group), per group: the Dock badge / taskbar overlay
   *  (lib/attention.ts). Gone once the boss looks at the group in the focused window. */
  attention: Record<number, number>;
  /** Increments when a turn begins or ends, so what lists the turns or their files reads again. */
  runSeq: number;
  /** Each working member's running turn (its steps and changed files grow as it goes), keyed by
   *  liveKey(group, member); filled by run events, seeded by the member list when it opens. */
  liveRuns: Record<string, Run>;
  /** Members whose failed turn was just retried, keyed by liveKey(group, member), until the new
   *  turn starts or ends (kept while the retry stays queued). */
  retrying: Record<string, RetryingMember>;
  /** The daemon is handing over to a newer one (after an update). */
  draining: boolean;
  /** Members whose turns that waits for (an older daemon does not say). */
  waitsFor: string[];
  /** What the boss has paused on this computer. */
  pause: Paused;
  /** IM channels (WeChat …): login, push window, groups on them. */
  im: ImStatus[];
  /** The engines' allowances, by engine (Codex, Antigravity). */
  quota: Record<string, QuotaSnapshot>;
  /** The usage scripts (#1077), read when Settings shows them. */
  usageSettings: UsageSettings | null;
  /** This computer's remote control: whether others may use its groups, codes, requests, devices. */
  remoteHost: RemoteHostStatus | null;
  /** The paired computers whose groups this one shows (after its own), and how each is. */
  hosts: RemoteHost[];
  /** Bumped per group whenever its library changes (the 资料 tab reads it again). */
  librarySeq: Record<number, number>;
  /** A library document to show in the 资料 tab (a `lib:` link was clicked), until it opens. */
  libraryOpen: string | null;
  /** The media open in the built-in viewer (seq: a fresh viewer each time). */
  viewer: ViewerState | null;
  /** Scheduled wake-ups and repeating schedules across all open projects and threads. */
  schedules: Schedule[];
  /** Whether the initial schedules list has finished loading. */
  schedulesLoaded: boolean;
  /** The left-rail all-projects Schedules view is open in the main pane. */
  schedulesOpen: boolean;
}

/** A member whose failed turn was just retried from the app. */
export interface RetryingMember {
  /** The failure notice message being retried, when started from that card. */
  messageId?: number;
  /** The failed run's id (if known), so an event for that old run does not clear retrying. */
  runId?: number;
  /** The failed task's id (if known), for task lists and pages when messages are not loaded. */
  cardId?: number;
  /** True once the daemon accepted the retry request. */
  accepted: boolean;
  /** Monotonic id for this retry attempt so stale responses never overwrite newer events. */
  token: number;
}

/** A file attached in the composer: uploading, uploaded (path) or failed (error). */
export interface Upload {
  id: number;
  name: string;
  size: number;
  image: boolean;
  /** Local object URL of an image, for its thumbnail (revoked when the file leaves the draft). */
  preview?: string;
  progress?: number;
  cancel?: () => void;
  path?: string;
  error?: string;
}

export interface Draft {
  text: string;
  files: Upload[];
}

/** An image or video the viewer can show; `open` hands it to the system's app (offered as a button). */
export interface ViewerImage {
  /** Stable key used to preserve selection when older chat history prepends. */
  key?: string;
  src: string;
  name: string;
  /** Defaults to "image". */
  kind?: "image" | "video";
  /** Chat origin metadata shown in the viewer header bar. */
  sender?: string;
  createdAt?: string;
  open?: () => void;
}

type ViewerState =
  | { mode: "static"; images: ViewerImage[]; index: number; seq: number }
  | { mode: "chat"; groupId: number; initialKey: string; fallback: ViewerImage; seq: number };

export const SEEN_KEY = "quattro.seen";
const parseObject = (raw: string | null): Record<string, unknown> => {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** The views of the side panel, from the top down: one at a time, or some of them together. */
export const PANEL_VIEWS = ["tasks", "members", "project"] as const;
export type PanelView = (typeof PANEL_VIEWS)[number];
/** (under "quattro.panelViews" an older version kept which of its three were on: not taken over) */
export const PANEL_KEY = "quattro.panel";
/** Threads in which the boss folded the panel (true) or opened it (false). */
export const PANEL_FOLDS_KEY = "quattro.panelFolds";
const loadFolds = (): State["panelFolds"] =>
  Object.fromEntries(
    Object.entries(parseObject(localStorage.getItem(PANEL_FOLDS_KEY))).filter(
      (e): e is [string, boolean] => typeof e[1] === "boolean",
    ),
  );
const loadPanel = (): Pick<State, "panelViews" | "panelTab"> => {
  const raw = parseObject(localStorage.getItem(PANEL_KEY));
  const kept = { tasks: raw.tasks === true, members: raw.members === true, project: raw.project === true };
  const panelTab = PANEL_TABS.find((tab) => tab === raw.tab) ?? "changes";
  // (an older version kept the members or the documents alone; the panel begins with the thread's own)
  const thread = kept.tasks || (kept.members ? kept.project : kept.project && panelTab !== "library");
  return { panelViews: thread ? kept : { tasks: true, members: false, project: false }, panelTab };
};

/** How the tasks are shown: chosen for the overview and for the threads, each by itself. */
export type TaskView = "list" | "map";
export const TASK_VIEWS_KEY = "quattro.taskViews";
const loadTaskViews = (): State["taskViews"] => {
  const raw = parseObject(localStorage.getItem(TASK_VIEWS_KEY));
  return { main: raw.main === "list" ? "list" : "map", thread: raw.thread === "map" ? "map" : "list" };
};

const loadSeen = (): Record<number, number> => {
  const raw = parseObject(localStorage.getItem(SEEN_KEY));
  const seen: Record<number, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    const id = Number(k);
    if (Number.isFinite(id) && typeof v === "number") seen[id] = v;
  }
  return seen;
};

const CLOSINGS_KEY = "quattro.closings";
const loadClosings = (): Closings => {
  const { since = {}, read = {} } = parseObject(localStorage.getItem(CLOSINGS_KEY)) as Partial<Closings>;
  return { since, read };
};
export function saveClosings(closings: Closings) {
  if (closings === state.closings) return;
  localStorage.setItem(CLOSINGS_KEY, JSON.stringify(closings));
  set({ closings });
}

const loadDrafts = (): Record<number, Draft> => {
  const saved = loadSavedChatDrafts();
  const drafts: Record<number, Draft> = {};
  for (const [k, text] of Object.entries(saved)) drafts[Number(k)] = { text, files: [] };
  return drafts;
};

export let state: State = {
  api: null,
  error: null,
  connected: null,
  groupsLoaded: false,
  groups: [],
  active: null,
  member: null,
  ...loadPanel(),
  taskViews: loadTaskViews(),
  openCard: null,
  taskDetail: null,
  taskFrom: null,
  changes: {},
  changesSeq: 0,
  runToOpen: null,
  panelOpen: true,
  panelOver: false,
  panelFolds: loadFolds(),
  wayBack: null,
  creating: false,
  appSettings: null,
  members: {},
  messages: {},
  asks: {},
  cards: {},
  loaded: {},
  preparedChats: [],
  replyTo: {},
  drafts: loadDrafts(),
  sending: {},
  seen: loadSeen(),
  closings: loadClosings(),
  stay: null,
  unread: {},
  attention: {},
  runSeq: 0,
  liveRuns: {},
  retrying: {},
  draining: false,
  waitsFor: [],
  pause: { all: null, projects: [], waiting: [] },
  im: [],
  quota: {},
  usageSettings: null,
  remoteHost: null,
  hosts: [],
  librarySeq: {},
  libraryOpen: null,
  viewer: null,
  schedules: [],
  schedulesLoaded: false,
  schedulesOpen: false,
};
const listeners = new Set<() => void>();
let waits = false;

export function set(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const was = state;
  const before = state.members;
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  const { active, groups } = state;
  if (active !== was.active) state.stay = active === null ? null : { id: active, seen: state.seen[active] ?? 0 };
  if (state.stay && (active !== was.active || groups !== was.groups))
    state.stay = stays(
      state.stay,
      groups.find((g) => g.id === active),
      state,
    );
  // A draft has no daemon ID or events of its own. Mirror every project roster update,
  // including office snapshots, with everyone at rest in the unstarted thread.
  if (state.members !== before) {
    for (const { id, project, draft } of state.groups) {
      if (!draft || project === undefined || state.members[project] === before[project]) continue;
      state.members[id] = (state.members[project] ?? []).map((m) => ({
        ...m,
        status: "idle",
        activity: "",
        action: null,
        waiting: null,
      }));
    }
  }
  if (!waits) listeners.forEach((l) => l());
}

/** Several changes at once: what reads the store looks at it one time, after the last. */
export function together(change: () => void) {
  waits = true;
  try {
    change();
  } finally {
    waits = false;
    listeners.forEach((l) => l());
  }
}

export const getState = () => state;

type Reading = Pick<State, "seen" | "closings" | "stay">;
let lastRead: { of: Reading; is: LastRead } | null = null;
/** What the boss has read, in the open chat as it was when they came to it: what is new there stays so until they
 *  leave. */
export function lastReadOf(s: Reading): LastRead {
  const { seen, closings, stay } = s;
  if (lastRead?.of.seen !== seen || lastRead.of.closings !== closings || lastRead.of.stay !== stay)
    lastRead = {
      of: { seen, closings, stay },
      is: { seen: stay ? { ...seen, [stay.id]: stay.seen } : seen, closings },
    };
  return lastRead.is;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let lastDrafts = state.drafts;
subscribe(() => {
  if (state.drafts === lastDrafts) return;
  lastDrafts = state.drafts;
  saveChatDrafts(state.drafts);
});

export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

export function fail(error: string | null) {
  set({ error });
}

let unreadable: { chat: number; error: string } | null = null;

/** A chat could not be read. One that was removed meanwhile has nothing to say. */
export function failReading(chat: number, error: string) {
  if (!state.groups.some((g) => g.id === chat)) return;
  unreadable = { chat, error };
  fail(error);
}

/** The chat was removed: the notice that it could not be read goes (the read can fail before the removal is told). */
export function forgetFailedRead(chat: number) {
  if (unreadable?.chat !== chat) return;
  if (state.error === unreadable.error) fail(null);
  unreadable = null;
}

const teams = new Map<number, Teammate[]>();
const sameMate = (a: Teammate, b: Teammate) =>
  a === b || (Object.keys(b) as (keyof Member)[]).every((k) => k === "action" || k === "activity" || a[k] === b[k]);

/** The people of a group: the same list while they only go from step to step (many times a second when
 *  a big team works), so those steps draw nothing but the rows that show them. */
export function useTeam(groupId: number): Teammate[] {
  return useStore((s) => {
    const now = s.members[groupId] ?? EMPTY;
    const kept = teams.get(groupId);
    if (kept?.length === now.length && now.every((m, i) => sameMate(kept[i], m))) return kept;
    teams.set(groupId, now);
    return now;
  });
}

/** Changes whenever the computer a group lives on changes state (empty for this computer's groups):
 *  an image keyed by it loads again once a paired computer is back. */
export function useHostEpoch(groupId: number): string {
  return useStore((s) => {
    const host = s.groups.find((g) => g.id === groupId)?.host;
    return host === undefined ? "" : (s.hosts.find((h) => h.id === host)?.since ?? "");
  });
}
