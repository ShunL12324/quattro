// App state: a small external store fed by the daemon's event stream.
import { createContext, useSyncExternalStore } from "react";

import { tellRoom } from "../features/office/live/acts";
import i18n from "../i18n";
import {
  type Api,
  type Card,
  type CardStatus,
  type ChangeRoot,
  type DaemonEvent,
  errorText,
  type Group,
  groupRef,
  type ImStatus,
  inTauri,
  type Member,
  type Message,
  type Paused,
  type QuotaSnapshot,
  remoteEvent,
  type RemoteHost,
  type RemoteHostStatus,
  type Run,
  UNSENT,
  type UsageSettings,
} from "./api";
import { atWindow, requestAttention, whenBack } from "./attention";
import { batched } from "./batch";
import { cardIndex, stageCards } from "./cards";
import { pruneDecisionDrafts } from "./decisionDrafts";
import { followAppLanguage, syncImLang } from "./im";
import { initialPrefs, shouldNotifyMessage } from "./prefs";
import { renamed } from "./rename";
import { chatName, draftThread, mainOf, projectOf, threadsOf } from "./threads";
/** Shared empty list for selectors (a stable reference keeps memoized values stable). */
export const EMPTY: never[] = [];
export const CACHED_VIEWS = 4;
/** Inline attachments in a retained chat belong to its group even while another is open. */
export const ChatGroup = createContext<number | null>(null);

/** The side panel's tabs: the project's, the same in all its threads. */
export type PanelTab = "changes" | "graph" | "files" | "library" | "settings";

export type SettingsSection =
  "appearance" | "notifications" | "channels" | "remote" | "updates" | "about" | "engines" | "statistics";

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
  /** Which views of the side panel are on (persisted): one at least; with none the panel itself is closed. */
  panelViews: Record<PanelView, boolean>;
  /** The card whose page was just left: scrolled to and briefly marked on the board. */
  openCard: number | null;
  /** Which stages of the board are unfolded (persisted). */
  stagesOpen: Record<OpenStage, boolean>;
  /** How many cards each stage shows (more on request). */
  stageShown: Record<OpenStage, number>;
  /** Bumped on every request to show changes, so a new request starts from a fresh list. */
  changesSeq: number;
  /** The card whose page is open. */
  taskDetail: number | null;
  /** Each group's changes: its roots, how many more the daemon left out (it lists 30), and whether
   *  it is still reading the others (the first time). `error`: why the last read failed; what was there stays. */
  changes: Record<number, { cwd: string; roots: ChangeRoot[]; hidden: number; partial: boolean; error?: unknown }>;
  /** The run whose log opens with the member's window (from a failure notice). */
  runToOpen: number | "latest" | null;
  panelOpen: boolean;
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

const NO_DRAFT: Draft = { text: "", files: [] };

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

const SEEN_KEY = "quattro.seen";
/** The stages the board shows; the finished tasks have a window of their own. */
export type OpenStage = Exclude<CardStatus, "done">;
const STAGES_KEY = "quattro.stagesOpen";
/** How many cards a stage of the board shows at a time. */
export const STAGE_PAGE: Record<OpenStage, number> = { doing: 50, todo: 50 };
const loadStages = (): Record<OpenStage, boolean> => {
  const fallback = { todo: true, doing: true };
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem(STAGES_KEY) ?? "{}") };
  } catch {
    return fallback;
  }
};
/** The views of the side panel, from the top down. */
export const PANEL_VIEWS = ["members", "tasks", "project"] as const;
export type PanelView = (typeof PANEL_VIEWS)[number];
const VIEWS_KEY = "quattro.panelViews";
const loadViews = (): Record<PanelView, boolean> => {
  const all = { members: true, tasks: true, project: true };
  try {
    const kept = { ...all, ...JSON.parse(localStorage.getItem(VIEWS_KEY) ?? "{}") };
    return PANEL_VIEWS.some((v) => kept[v]) ? kept : all;
  } catch {
    return all;
  }
};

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
  member: null,
  panelTab: "changes",
  panelViews: loadViews(),
  openCard: null,
  taskDetail: null,
  stagesOpen: loadStages(),
  stageShown: STAGE_PAGE,
  changes: {},
  changesSeq: 0,
  runToOpen: null,
  panelOpen: true,
  creating: false,
  appSettings: null,
  members: {},
  messages: {},
  asks: {},
  cards: {},
  loaded: {},
  preparedChats: [],
  replyTo: {},
  drafts: {},
  sending: {},
  seen: loadSeen(),
  unread: {},
  attention: {},
  runSeq: 0,
  liveRuns: {},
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
};
const listeners = new Set<() => void>();
let waits = false;

function set(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const before = state.members;
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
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
function together(change: () => void) {
  waits = true;
  try {
    change();
  } finally {
    waits = false;
    listeners.forEach((l) => l());
  }
}

export const getState = () => state;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

/** The key of a member's running turn in `liveRuns`. */
export const liveKey = (groupId: number, member: string) => `${groupId}:${member}`;

/** liveRuns with a run in it while it runs, and without it once it ended. */
function withRun(runs: Record<string, Run>, run: Run): Record<string, Run> {
  const key = liveKey(run.group_id, run.member);
  if (run.status === "running") return { ...runs, [key]: run };
  if (runs[key]?.id !== run.id) return runs;
  const { [key]: _ended, ...rest } = runs;
  return rest;
}

/** Replaces or inserts by id, keeping id order. */
function upsert<T extends { id: number }>(list: T[] = [], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i >= 0) return list.map((x) => (x.id === item.id ? { ...x, ...item } : x));
  return [...list, item].sort((a, b) => a.id - b.id);
}

/** A group as the daemon has it now: what it leaves out of the group is not so any more (a thread open again). */
const whole = (g: Group): Group => ({ closed_at: undefined, result: undefined, ...g });

/** The cards as read, each done one with the body it was already given (the list leaves them out). */
function keepBodies(before: Card[] = [], read: Card[]) {
  const known = new Map(before.filter((c) => !c.body_left_out).map((c) => [c.id, c]));
  return read.map((c) => {
    const had = c.body_left_out ? known.get(c.id) : undefined;
    return had?.updated_at === c.updated_at ? { ...c, body: had.body, body_left_out: false } : c;
  });
}

const sortMembers = (list: Member[]) => [...list].sort((a, b) => Number(b.is_lead) - Number(a.is_lead) || a.id - b.id);

/** Keep recruitments, edits and dismissals that arrived while the roster was being read. */
function readMembers(read: Member[], before: Member[] = [], now: Member[] = []) {
  const was = new Map(before.map((m) => [m.id, m]));
  const result = new Map(read.map((m) => [m.id, m]));
  for (const m of now) {
    if (m !== was.get(m.id)) result.set(m.id, m);
    was.delete(m.id);
  }
  for (const id of was.keys()) result.delete(id);
  return sortMembers([...result.values()]);
}

/** Unread counts at most this far back (the rail shows 99+ beyond it). */
const UNREAD_CAP = 100;
let reloadSeq = 0;

// A paired computer can keep the whole list waiting. Keep fields updated by events during
// that wait, while still taking changes to other fields that we missed while disconnected.
function keepUpdates(read: Group, before: Group | undefined, now: Group) {
  if (now === before) return read;
  const changed = (Object.keys(now) as (keyof Group)[]).filter((key) => now[key] !== before?.[key]);
  return { ...read, ...Object.fromEntries(changed.map((key) => [key, now[key]])) };
}

function reconcileGroups(read: Group[], before: Group[], currentGroups: Group[]) {
  const was = new Map(before.map((g) => [g.id, g]));
  const now = new Map(currentGroups.map((g) => [g.id, g]));
  const groups: Group[] = [];
  for (const g of read) {
    const current = now.get(g.id);
    if (current) groups.push(keepUpdates(g, was.get(g.id), current));
    else if (!was.has(g.id)) groups.push(g);
    now.delete(g.id);
  }
  // Threads created during the request are absent from the response. Keep drafts with their project.
  for (const g of now.values()) if (!g.draft && !was.has(g.id)) groups.push(g);
  for (const g of now.values()) if (g.draft && groups.some((p) => p.id === g.project)) groups.push(g);
  return groups;
}

/** Counts each group's unread messages from others since the boss last saw it. */
async function countUnread(api: Api, groups: Group[], seq: number) {
  const from = state.seen;
  const pages = await Promise.all(
    groups.map(async (g) => {
      const seen = from[g.id] ?? 0;
      if ((g.last_message_id ?? 0) <= seen) return [];
      if (g.unread_ids) return g.unread_ids;
      const list = await api.messages(g.id, { after: seen, limit: UNREAD_CAP }).catch(() => undefined);
      return list?.filter((m) => m.sender !== "boss" && m.kind !== "aside").map((m) => m.id);
    }),
  );
  if (api !== state.api || seq !== reloadSeq) return;
  const present = new Set(state.groups.map((g) => g.id));
  const unread = { ...state.unread };
  groups.forEach((g, i) => {
    const ids = pages[i];
    if (!ids || !present.has(g.id)) return;
    const seen = state.seen[g.id] ?? 0;
    const pending = new Set(ids.filter((id) => id > seen));
    // A fallback page can also contain events received during either request. Count them once.
    const list = state.messages[g.id] ?? [];
    const after = Math.max(seen, g.last_message_id ?? 0);
    for (let j = list.length - 1; j >= 0 && list[j].id > after; j--) {
      const m = list[j];
      if (m.sender !== "boss" && m.kind !== "aside") pending.add(m.id);
    }
    unread[g.id] = Math.min(UNREAD_CAP, pending.size);
  });
  set({ unread });
}

/** Whether the conversation is the one on the screen. */
const reading = (id: number) => state.active === id;

/** The boss looks at the group (it shows in the focused window): what waited there is seen. */
function lookedAt(groupId: number) {
  if (state.attention[groupId] && atWindow()) set((s) => ({ attention: { ...s.attention, [groupId]: 0 } }));
}

function markSeen(groupId: number) {
  lookedAt(groupId);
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
  if (state.api !== api || !state.groups.some((g) => g.id === id)) return;
  pruneDecisionDrafts(
    id,
    asks.map((m) => m.id),
  );
  set((s) => ({
    asks: { ...s.asks, [id]: asks },
    groups: s.groups.map((g) => (g.id === id ? { ...g, waiting: asks.length } : g)),
  }));
}

/** The thread each project was left on: opening the project goes back to it. */
const lastThread = new Map<number, number>();
/** What a project opens on: the thread it was left on, else main. */
export function threadToOpen(project: number) {
  const last = lastThread.get(project);
  return threadsOf(state.groups, project).some((g) => g.id === last) ? last! : project;
}

/** Keeps what the thread list says of a group up to date between two reads of the list. The same list
 *  while that says nothing new: a member's step draws no group again. */
function listed(groups: Group[], id: number, patch: (g: Group) => Partial<Group>) {
  const g = groups.find((x) => x.id === id);
  if (!g) return groups;
  const next = { ...g, ...patch(g) };
  return (Object.keys(next) as (keyof Group)[]).every((k) => next[k] === g[k])
    ? groups
    : groups.map((x) => (x === g ? next : x));
}

/** The members of a project's chat, or while only a thread of it was opened, the same people as there. */
export const teamOf = (s: State, project: number): Member[] =>
  s.members[project] ??
  (s.active !== null && mainOf(s.groups, s.active) === project ? s.members[s.active] : undefined) ??
  EMPTY;

/** What changed in the group's folder: its project's, the same for all its threads. */
export function groupChanges(s: State, chat: number | null) {
  if (chat === null) return undefined;
  const id = mainOf(s.groups, chat);
  const cached = s.changes[id];
  return cached && s.groups.find((g) => g.id === id)?.cwd === cached.cwd ? cached : undefined;
}

/** The tasks of a thread; in Headquarters those of the whole project, its open threads' too. */
export const projectCards = (s: Pick<State, "groups" | "cards">, id: number): Card[] =>
  s.groups
    .filter((g) => g.id === id || (g.project === id && !g.closed_at && !g.draft))
    .flatMap((g) => s.cards[g.id] ?? []);

/** The finished tasks of a chat, the newest first; in Headquarters those of all the project's threads, closed ones too. */
export const finishedCards = (s: Pick<State, "groups" | "cards">, id: number): Card[] =>
  stageCards(
    s.groups.filter((g) => g.id === id || (g.project === id && !g.draft)).flatMap((g) => s.cards[g.id] ?? []),
    "done",
  );

/** A card by its number, in whichever thread of the group's project it is (defaults to the open project). */
export function findCard(
  s: Pick<State, "groups" | "cards" | "active">,
  id: number | null,
  inGroup: number | null = s.active,
): Card | undefined {
  if (id === null || inGroup === null) return undefined;
  const direct = s.cards[inGroup];
  if (direct) {
    const hit = cardIndex(direct).get(id);
    if (hit) return hit;
  }
  const project = mainOf(s.groups, inGroup);
  const host = groupRef(project).host;
  for (const g of s.groups) {
    if (g.id === inGroup) continue;
    if (groupRef(g.id).host !== host) continue;
    if (g.id !== project && g.project !== project) continue;
    const cards = s.cards[g.id];
    const hit = cards ? cardIndex(cards).get(id) : undefined;
    if (hit) return hit;
  }
  return undefined;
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
    actions.fail(errorText(e));
  }
}

/** Whether the open chat is of this project. */
const inProject = (project: number) => state.active !== null && mainOf(state.groups, state.active) === project;

// Ignore out-of-order responses when a later open, turn completion or folder change starts a refresh.
const changesRequests = new Map<number, symbol>();
async function refreshChanges(chat: number, fresh = true) {
  const api = state.api;
  const id = mainOf(state.groups, chat);
  const cwd = state.groups.find((g) => g.id === id)?.cwd;
  if (!api || !cwd) return;
  const token = Symbol();
  changesRequests.set(id, token);
  const current = () =>
    changesRequests.get(id) === token && state.api === api && state.groups.find((g) => g.id === id)?.cwd === cwd;
  const save = ({ roots, roots_hidden = 0, partial = false }: Awaited<ReturnType<Api["changes"]>>) => {
    if (current()) set((s) => ({ changes: { ...s.changes, [id]: { cwd, roots, hidden: roots_hidden, partial } } }));
  };
  try {
    let result = await api.changes(id, fresh && !!groupChanges(state, id));
    if (!current()) return;
    save(result);
    if (result.stale) {
      result = await api.changes(id, true);
      if (!current()) return;
      save(result);
    }
  } catch (e) {
    if (!current()) return;
    // with nothing whole to show, the list itself says it and offers to read again
    const before = groupChanges(state, id);
    if (before && !before.partial && inProject(id)) actions.fail(errorText(e));
    const kept = before ?? { cwd, roots: [], hidden: 0, partial: true };
    set((s) => ({ changes: { ...s.changes, [id]: { ...kept, error: e } } }));
  } finally {
    if (changesRequests.get(id) === token) changesRequests.delete(id);
  }
}

// Focusing a rail row and opening it share one snapshot, including on the first visit.
/** The project whose changes were read when it was opened. */
let changesOf: number | null = null;
const groupReads = new WeakMap<Api, Map<number, Promise<void>>>();
// A live event after reconnect can advance the tail past a hole in the cached history.
// Remember the last continuous tail until a fresh page has joined it, even across repeated outages.
const unjoined = new Map<number, number>();
function rememberTails(host?: number) {
  for (const { id, host: source } of state.groups) {
    const list = state.messages[id];
    if ((host === undefined || source === host) && list?.length && !unjoined.has(id))
      unjoined.set(id, list[list.length - 1].id);
  }
}

async function loadGroup(id: number, prepare = false) {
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
  const detail = await api.conversation(id, !!group?.conversation_snapshot);
  if (group?.draft) detail.cards = detail.messages = detail.asks = [];
  const { messages, asks } = detail;
  if (state.api !== api || groupReads.get(api) !== reads || !state.groups.some((g) => g.id === id)) return;
  pruneDecisionDrafts(
    id,
    asks.map((m) => m.id),
  );
  set((s) => {
    const merged = joinPage(id, s.messages[id], messages);
    const lastId = merged[merged.length - 1]?.id ?? 0;
    return {
      members: { ...s.members, [roster]: readMembers(detail.members, before, s.members[roster]) },
      cards: { ...s.cards, [id]: keepBodies(s.cards[id], detail.cards) },
      messages: { ...s.messages, [id]: merged },
      asks: { ...s.asks, [id]: asks },
      loaded: { ...s.loaded, [id]: true },
      groups: s.groups.map((g) =>
        g.id === id
          ? {
              ...g,
              ...(!g.draft && whole(detail.group)),
              last_message_id: Math.max(g.last_message_id ?? 0, lastId),
              waiting: asks.length,
            }
          : g,
      ),
    };
  });
}

/** The newest messages as the daemon sends them on (re)loading a group (api.messages' default). */
const PAGE = 200;

/**
 * The cached list joined with a newly loaded newest page. A full page that starts after the last
 * cached message may leave out messages between them (more than a page arrived while disconnected):
 * the page then replaces the list, so it stays one continuous run that "older" pages back from.
 */
function joinPage(id: number, current: Message[] = [], page: Message[]) {
  const last = unjoined.get(id) ?? current[current.length - 1]?.id ?? 0;
  unjoined.delete(id);
  if (page.length >= PAGE && page[0].id > last) {
    // Drop reads anchored to the old page, but keep events newer than the response.
    olderInFlight.delete(id);
    return page.concat(current.filter((m) => m.id > page[page.length - 1].id));
  }
  return mergeMessages(current, page);
}

function mergeMessages(current: Message[] = [], incoming: Message[]) {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

export const actions = {
  /** A running turn read from the daemon (the member list opening before any run event came). */
  liveRun(run: Run) {
    set((s) => ({ liveRuns: withRun(s.liveRuns, run) }));
  },
  start(api: Api) {
    rememberTails();
    set({ api, changes: {}, connected: null, error: null, liveRuns: {} });
    followAppLanguage(getState);
    const refresh = () => {
      void actions.reload().catch((e) => actions.fail(errorText(e)));
      // a daemon that started handing over before this connection (the app asked it at launch)
      void api.health().then(
        (h) => api === state.api && set({ draining: !!h.draining, waitsFor: h.waits_for ?? [] }),
        () => undefined,
      );
      void api.paused().then(
        (pause) => api === state.api && set({ pause }),
        () => undefined,
      );
      // remote control: this computer as host, and the computers it uses
      void api.remoteHost().then(
        (remoteHost) => api === state.api && set({ remoteHost }),
        () => undefined,
      );
      // the engines' allowances (an older daemon has none)
      void api.quota().then(
        (list) => api === state.api && set({ quota: Object.fromEntries(list.map((q) => [q.engine, q])) }),
        () => undefined,
      );
      // the IM channels, and the app's language for what they say
      void api.im().then(
        (im) => {
          if (api !== state.api) return;
          set({ im });
          syncImLang(api, state.im);
        },
        () => undefined,
      );
    };
    const close = api.events(
      batched((events) => together(() => events.forEach(applyEvent))),
      (connected) => {
        const reconnect = connected && state.connected === false;
        if (reconnect) {
          rememberTails();
          groupReads.delete(api);
        }
        // A final run event may have been missed. Open logs must read the latest status again.
        set({ connected, ...(reconnect && { liveRuns: {}, runSeq: state.runSeq + 1 }) });
        if (reconnect) refresh();
      },
    );
    refresh();
    return close;
  },

  async reload() {
    const { api, groups: before, hosts: previousHosts } = state;
    if (!api) return;
    const seq = ++reloadSeq;
    const [own, hosts] = await Promise.all([api.groups(null, UNREAD_CAP), api.remoteHosts().catch(() => state.hosts)]);
    if (api !== state.api || seq !== reloadSeq) return;
    // a paired computer's groups: fresh while it is online, else the ones already shown
    const remote = await Promise.all(
      hosts.map((h) => (h.state === "online" ? api.groups(h.id, UNREAD_CAP).catch(() => undefined) : undefined)),
    );
    if (api !== state.api || seq !== reloadSeq) return;
    groupReads.delete(api);
    const currentHosts = state.hosts === previousHosts ? hosts : state.hosts;
    const read = [...own];
    const paired = currentHosts.flatMap((h) => {
      const page = remote[hosts.findIndex((host) => host.id === h.id)];
      if (page) read.push(...page);
      return page ?? state.groups.filter((g) => g.host === h.id && !g.draft);
    });
    const groups = reconcileGroups([...own, ...paired], before, state.groups);
    // A group may have disappeared while its removal event could not reach this window.
    const present = new Set(groups.map((g) => g.id));
    const remaining = (counts: Record<number, number>) =>
      Object.fromEntries(Object.entries(counts).filter(([id]) => present.has(Number(id))));
    const firstLoad = !state.groupsLoaded;
    const current = state.active;
    const active = groups.some((g) => g.id === current) ? current : (groups[0]?.id ?? null);
    set({
      hosts: currentHosts,
      groups,
      groupsLoaded: true,
      attention: remaining(state.attention),
      unread: remaining(state.unread),
    });
    void countUnread(api, read, seq);
    if (active === null) set({ active: null, member: null });
    else if (active === current) await loadGroup(active);
    else await actions.select(active);

    // Fill spare view slots one local conversation at a time after the initial paint.
    if (firstLoad) {
      const candidates = own
        .filter((g) => g.id !== active && g.last_message_id)
        .sort((a, b) => b.last_message_id! - a.last_message_id!)
        .slice(0, CACHED_VIEWS - 1);
      const prepareNext = () => {
        const next = candidates.shift();
        if (!next || state.api !== api || state.connected === false || document.hidden) return;
        const prepare = () => {
          if (state.api !== api || state.connected === false || document.hidden) return;
          if (state.groups.some((g) => g.id === next.id)) void actions.prepareGroup(next.id).then(prepareNext);
          else prepareNext();
        };
        if (typeof requestIdleCallback === "function") requestIdleCallback(prepare, { timeout: 150 });
        else setTimeout(prepare, 0);
      };
      prepareNext();
    }
  },

  async prepareGroup(id: number) {
    if (!state.api || state.active === id || state.connected === false) return;
    const api = state.api;
    if (!state.loaded[id]) await loadGroup(id, true).catch(() => {}); // Selection retries a failed speculative read.
    // Mount a hidden view once it has data (one opened before may have left the kept ones). A click
    // during the read has already mounted it.
    if (state.api === api && state.loaded[id] && state.active !== id && state.preparedChats[0] !== id)
      set((s) => ({
        preparedChats: [id, ...s.preparedChats.filter((x) => x !== id)].slice(0, CACHED_VIEWS - 1),
      }));
  },

  async select(id: number) {
    set({
      active: id,
      preparedChats: state.preparedChats.filter((prepared) => prepared !== id),
      openCard: null,
      taskDetail: null,
      stageShown: STAGE_PAGE,
    });
    try {
      await loadGroup(id);
    } catch (e) {
      if (state.active === id) actions.fail(errorText(e));
    }
  },

  /** User opened a group (rail, palette, new group): always land in its conversation. */
  open(id: number) {
    const g = state.groups.find((x) => x.id === id);
    if (g) lastThread.set(projectOf(g), id);
    const left = state.groups.find((x) => x.id === state.active);
    set({ member: null });
    const opened = actions.select(id);
    // a new thread left before anything was written in it: nothing stays of it
    if (left?.draft && left.id !== id && !draftOf(left.id).text.trim() && !draftOf(left.id).files.length)
      applyEvent({ kind: "group_removed", group_id: left.id });
    return opened;
  },

  /** A new thread of the project, open and empty; `origin`: split off there. (One like it that has not
   *  begun is opened again.) */
  newThread(project: number, origin: Group["origin"] = null) {
    const main = state.groups.find((g) => g.id === project);
    if (!main) return;
    const same = (g: Group) => g.origin?.thread === origin?.thread && g.origin?.message === origin?.message;
    let draft = state.groups.find((g) => g.draft && g.project === project && same(g));
    for (let n = 0; !draft; n++) {
      const next = draftThread(main, i18n.t("app:threads.new"), origin, n);
      if (!state.groups.some((g) => g.id === next.id)) draft = next;
    }
    const { id } = draft;
    if (!state.groups.includes(draft)) set((s) => ({ groups: upsert(s.groups, draft) }));
    void actions.open(id);
  },
  /** Splits a thread off a chat, at a message or as it is now. */
  fork(groupId: number, message: number | null = null) {
    actions.newThread(mainOf(state.groups, groupId), { thread: groupId, message });
  },
  /**
   * Sends what the boss wrote: the conversation shows it and the composer is free at once. Messages of a
   * group go one after another. One that fails goes back into the composer, before what was typed since.
   */
  async send(id: number, text: string, mentions: string[]) {
    const api = state.api!;
    const { files } = draftOf(id);
    const reply_to = state.replyTo[id] ?? null;
    const attachments = files.flatMap((f) => f.path ?? []);
    const m: Message = {
      id: nextUnsent++,
      group_id: id,
      sender: "boss",
      kind: "chat",
      text,
      mentions,
      reply_to,
      attachments,
      created_at: new Date().toISOString(),
    };
    set((s) => ({
      sending: { ...s.sending, [id]: [...(s.sending[id] ?? []), m] },
      // (not actions.draft: the files' thumbnails are let go once they are sent)
      drafts: { ...s.drafts, [id]: NO_DRAFT },
      replyTo: { ...s.replyTo, [id]: null },
    }));
    const request = (lastSent.get(id) ?? Promise.resolve())
      .catch(() => {})
      .then(() => api.post(id, text, { reply_to, attachments }));
    lastSent.set(id, request);
    try {
      const sent = await request;
      set((s) => arrived(s, id, sent, m));
      for (const f of files) if (f.preview) URL.revokeObjectURL(f.preview);
    } catch (e) {
      set((s) => {
        const since = s.drafts[id] ?? NO_DRAFT;
        return {
          sending: { ...s.sending, [id]: without(s.sending[id], m) },
          drafts: {
            ...s.drafts,
            [id]: { text: [text, since.text].filter(Boolean).join("\n"), files: [...files, ...since.files] },
          },
          replyTo: { ...s.replyTo, [id]: s.replyTo[id] ?? reply_to },
        };
      });
      throw e;
    }
  },

  /** The boss's first words in a new thread: it begins with them. What `left` keeps of the draft goes along. */
  async beginThread(draft: Group, text: string, attachments: string[], left: (d: Draft) => Draft) {
    const { group, message } = await state.api!.beginThread(draft.project!, text, attachments, draft.origin);
    actions.draft(draft.id, left);
    const { [draft.id]: rest = NO_DRAFT, ...drafts } = state.drafts;
    const { [draft.id]: team, ...members } = state.members;
    const here = state.active === draft.id;
    set((s) => ({
      drafts: { ...drafts, [group.id]: rest },
      groups: upsert(
        s.groups.filter((g) => g.id !== draft.id),
        // (its row shows them at once, whichever comes first: this answer or the message's event)
        { ...lineOf(message, group), ...s.groups.find((g) => g.id === group.id), ...group },
      ),
      members: { ...members, [group.id]: members[group.id] ?? team },
      messages: { ...s.messages, [group.id]: upsert(s.messages[group.id], message) },
    }));
    if (here) await actions.open(group.id);
  },

  /** Opens a member's window over what is shown; `group`: the thread it is meant in (the open one). */
  openMember(name: string, group = state.active) {
    if (group === null) return;
    set({ member: { name, group }, runToOpen: null });
    // a thread not opened yet: who is in it is still to be read
    if (!state.members[group]) loadGroup(group, true).catch((e) => actions.fail(errorText(e)));
  },
  closeMember() {
    set({ member: null, runToOpen: null });
  },
  /** Reads who is where in a project. What changed while that was read is newer and stays. */
  async loadOffice(project: number) {
    const { api, members: before } = state;
    if (!api) return;
    const threads = state.groups.filter((g) => g.project === project && !g.closed_at && !g.draft).map((g) => g.id);
    const ids = [project, ...threads];
    let read: Member[];
    try {
      // (a paired computer with an older version has no office: thread by thread)
      read = await api.office(project).catch(async () => (await Promise.all(ids.map(api.members))).flat());
    } catch (e) {
      actions.fail(errorText(e));
      return;
    }
    if (state.api !== api) return;
    set((s) => ({
      members: {
        ...s.members,
        ...Object.fromEntries(
          ids.map((id) => {
            const [was, is] = [before[id] ?? [], s.members[id] ?? []];
            const list = read
              .filter((m) => m.group_id === id)
              .map((m) => {
                const known = is.find((x) => x.id === m.id);
                return known ? { ...known, ...m, tokens_total: m.tokens_total ?? known.tokens_total } : m;
              });
            return [id, list.length ? readMembers(list, was, is) : is];
          }),
        ),
      },
    }));
  },
  /** Reads the tasks of a project and of all its open threads. What changed while that was read is newer and stays. */
  async loadProjectCards(project: number) {
    await loadCards(
      state.groups
        .filter((g) => g.id === project || (g.project === project && !g.closed_at && !g.draft))
        .map((g) => g.id),
    );
  },
  /** Reads the open questions to the boss of these chats. */
  async loadAsks(ids: number[]) {
    // (one that cannot be read is without its words; it is answered in its thread)
    await Promise.allSettled(ids.map(refreshAsks));
  },
  /** The tasks of the project's closed threads, once: nothing changes there. */
  async loadClosedCards(project: number) {
    await loadCards(
      state.groups.filter((g) => g.project === project && g.closed_at && !state.cards[g.id]).map((g) => g.id),
    );
  },
  /** A tab of the side panel, shown. */
  showTab(panelTab: PanelTab) {
    if ((panelTab === "changes" || panelTab === "graph") && state.active !== null) void refreshChanges(state.active);
    actions.showView("project");
    set({ panelOpen: true, panelTab });
  },
  /** Reads a project's changes again, after that failed. */
  readChanges: (project: number) => refreshChanges(project),
  /** The changes, from their list. */
  showChanges() {
    actions.showTab("changes");
    set((s) => ({ changesSeq: s.changesSeq + 1 }));
  },
  /** Turns a view of the side panel on or off. The last one goes with the panel, and is back when that opens. */
  toggleView(view: PanelView) {
    const panelViews = { ...state.panelViews, [view]: !state.panelViews[view] };
    if (!PANEL_VIEWS.some((v) => panelViews[v])) return set({ panelOpen: false });
    localStorage.setItem(VIEWS_KEY, JSON.stringify(panelViews));
    set({ panelViews });
  },
  showView(view: PanelView) {
    if (!state.panelViews[view]) actions.toggleView(view);
  },
  /** Shows a card's page (from a chat chip, the palette, a link, the board): of any thread of the open project. */
  openCard(id: number) {
    if (!findCard(state, id)) return;
    actions.showView("tasks");
    set({ member: null, taskDetail: id });
  },
  /** Leaves a card's page; its row on the board comes into view, briefly marked. */
  closeTask() {
    const card = findCard(state, state.taskDetail);
    if (!card) return set({ taskDetail: null });
    // a subtask is shown inside its parent, in the parent's stage
    const top = findCard(state, card.parent ?? null) ?? card;
    const { status } = top;
    // (the finished ones have a window of their own)
    if (status === "done") return set({ taskDetail: null });
    const page = STAGE_PAGE[status];
    const cards = projectCards(state, state.active!);
    const upTo = Math.ceil((stageCards(cards, status).findIndex((c) => c.id === top.id) + 1) / page) * page;
    actions.setStageOpen(status, true);
    set((s) => ({
      taskDetail: null,
      openCard: top.id,
      stageShown: { ...s.stageShown, [status]: Math.max(upTo, s.stageShown[status]) },
    }));
    setTimeout(() => {
      if (state.openCard === top.id) set({ openCard: null });
    }, 1800);
  },
  setStageOpen(status: OpenStage, open: boolean) {
    if (state.stagesOpen[status] === open) return;
    const stagesOpen = { ...state.stagesOpen, [status]: open };
    localStorage.setItem(STAGES_KEY, JSON.stringify(stagesOpen));
    set({ stagesOpen });
  },
  showMoreCards(status: OpenStage) {
    set((s) => ({ stageShown: { ...s.stageShown, [status]: s.stageShown[status] + STAGE_PAGE[status] } }));
  },
  /** Reads the body the group's list left out of a done card. */
  async loadCardBody(groupId: number, id: number) {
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
  },
  openSettings() {
    actions.showTab("settings");
  },
  /** Reads which usage scripts are set (an older daemon knows of none). */
  async loadUsageSettings() {
    const usageSettings = await state.api?.usageSettings().catch(() => null);
    if (usageSettings) set({ usageSettings });
  },
  appSettings(open: boolean | SettingsSection) {
    set({ appSettings: open === false ? null : open === true ? "appearance" : open });
  },
  newGroup(open: boolean) {
    set({ creating: open });
  },
  /** A member's window with a run's log open: the one named, or its newest. */
  showMemberLog(name: string, run: number | "latest" = "latest", group = state.active) {
    actions.openMember(name, group);
    set({ runToOpen: run });
  },
  runShown() {
    set({ runToOpen: null });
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
    for (const f of before.files) {
      if (f.cancel && !next.files.some((k) => k.id === f.id)) f.cancel();
      if (f.preview && !next.files.some((k) => k.preview === f.preview)) URL.revokeObjectURL(f.preview);
    }
    set((s) => ({ drafts: { ...s.drafts, [groupId]: next } }));
  },

  /** How far an attachment's upload is, in whichever draft holds it by now. */
  upload(id: number, patch: Partial<Upload>) {
    for (const [groupId, d] of Object.entries(state.drafts))
      if (d.files.some((f) => f.id === id))
        actions.draft(Number(groupId), { files: d.files.map((f) => (f.id === id ? { ...f, ...patch } : f)) });
  },

  /** Loads older pages until message `messageId` is in the list (a related message far back).
   *  Shares any in-flight `loadOlder` for the same group and stops as soon as `alive()` turns false. */
  async loadThrough(id: number, messageId: number, alive: () => boolean = () => true) {
    while (alive() && state.active === id && (state.messages[id]?.[0]?.id ?? 0) > messageId) {
      const pending = olderInFlight.get(id);
      const more = pending ? await pending : await actions.loadOlder(id, 1000);
      if (!more) return;
    }
  },

  async loadOlder(id: number, limit = 100) {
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
  },

  /** A library document in the 资料 tab (a `lib:` link). */
  openLibrary(name: string) {
    actions.showTab("library");
    set({ libraryOpen: name });
  },
  libraryOpened() {
    set({ libraryOpen: null });
  },

  /** This computer's remote control as the daemon just answered (its event follows). */
  remoteHost(remoteHost: RemoteHostStatus) {
    set({ remoteHost });
  },

  switchNow: () => state.api?.switchNow().catch((e) => actions.fail(errorText(e))),
  /** Ends the pause of a project or of everything on this computer (null). */
  async goOn(project: number | null) {
    const { api } = state;
    if (!api) return;
    try {
      const pause = await api.goOn(project);
      if (api === state.api) set({ pause });
    } catch (e) {
      actions.fail(errorText(e));
    }
  },
  fail(error: string | null) {
    set({ error });
  },
  /** Opens the built-in viewer on a static list of images/videos (null closes it). */
  viewImages(images: ViewerImage[] | null, index = 0) {
    set((s) => ({
      viewer: images?.length ? { mode: "static", images, index, seq: (s.viewer?.seq ?? 0) + 1 } : null,
    }));
  },
  /** Opens the built-in viewer across all images and videos in `groupId`'s chat history. */
  viewChatMedia(groupId: number, initialKey: string, fallback: ViewerImage) {
    set((s) => ({
      viewer: { mode: "chat", groupId, initialKey, fallback, seq: (s.viewer?.seq ?? 0) + 1 },
    }));
  },
};

/** The list's last line and its time after `m` (words said while working do not count as a message). */
const lineOf = (m: Message, g: Group): Partial<Group> => ({
  last_line: { who: m.sender, text: m.text },
  last_at: m.kind === "aside" ? g.last_at : m.created_at,
});
const withName = (list: string[] = [], name: string, on: boolean) =>
  list.includes(name) === on ? list : on ? [...list, name] : list.filter((n) => n !== name);

/** Waits for something other than the boss (what waits for the boss is counted on its own). */
const waitsOn = (m: Member) => m.status !== "working" && !!m.waiting && m.waiting.kind !== "boss";

let nextUnsent = UNSENT;
/** The newest message on its way, by group: the next one waits for it, so they arrive in order. */
const lastSent = new Map<number, Promise<unknown>>();
const without = (list: Message[] = [], m: Message) => list.filter((x) => x.id !== m.id);
/** With a message, new or changed. One that comes in is nearly always the newest: added at the end, however
 *  long the chat. */
const withMessage = (list: Message[] = [], m: Message) =>
  list.length && list[list.length - 1].id < m.id ? [...list, m] : upsert(list, m);
/** Takes in a message from the daemon; `mine`: the row shown for it until now, which it takes over. */
function arrived(s: State, id: number, m: Message, mine?: Message): Pick<State, "messages" | "sending"> {
  return {
    messages: { ...s.messages, [id]: withMessage(s.messages[id], mine ? { ...m, local: mine.id } : m) },
    sending: mine ? { ...s.sending, [id]: without(s.sending[id], mine) } : s.sending,
  };
}

const draftOf = (groupId: number): Draft => state.drafts[groupId] ?? NO_DRAFT;
/** At most one in-flight `loadOlder` page request per group, shared by concurrent `loadThrough` callers. */
const olderInFlight = new Map<number, Promise<boolean>>();

function applyEvent(e: DaemonEvent) {
  tellRoom(e, state.members);
  switch (e.kind) {
    case "group": {
      const hadNone = state.active === null;
      const { cwd } = state.groups.find((g) => g.id === e.group.id) ?? {};
      set((s) => ({ groups: upsert(s.groups, whole(e.group)) }));
      if (hadNone) void actions.select(e.group.id);
      if (inProject(e.group.id) && cwd !== e.group.cwd) void refreshChanges(e.group.id);
      break;
    }
    case "work":
      set((s) => ({ groups: listed(s.groups, e.group_id, () => ({ work: e.work })) }));
      break;
    case "shares":
      set((s) => ({ groups: listed(s.groups, e.group_id, () => ({ shares: e.shares })) }));
      break;
    case "group_removed": {
      unjoined.delete(e.group_id);
      olderInFlight.delete(e.group_id);
      lastSent.delete(e.group_id);
      pruneDecisionDrafts(e.group_id, []);
      const wasActive = state.active === e.group_id;
      const gone = state.groups.find((g) => g.id === e.group_id);
      const next = wasActive
        ? ((
            state.groups.find((g) => g.id === gone?.project) ??
            state.groups.find((g) => g.id !== e.group_id && g.project !== e.group_id)
          )?.id ?? null)
        : state.active;
      set((s) => {
        const { [e.group_id]: _m, ...messages } = s.messages;
        const { [e.group_id]: _mem, ...members } = s.members;
        const { [e.group_id]: _c, ...cards } = s.cards;
        const { [e.group_id]: _r, ...replyTo } = s.replyTo;
        const { [e.group_id]: left, ...drafts } = s.drafts;
        for (const f of left?.files ?? []) {
          f.cancel?.();
          if (f.preview) URL.revokeObjectURL(f.preview);
        }
        const { [e.group_id]: _chg, ...changes } = s.changes;
        const { [e.group_id]: _l, ...loaded } = s.loaded;
        const { [e.group_id]: _s, ...seen } = s.seen;
        const { [e.group_id]: _attention, ...attention } = s.attention;
        const { [e.group_id]: _unread, ...unread } = s.unread;
        const { [e.group_id]: _asks, ...asks } = s.asks;
        const { [e.group_id]: _sending, ...sending } = s.sending;
        const { [e.group_id]: _library, ...librarySeq } = s.librarySeq;
        localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
        return {
          attention,
          unread,
          asks,
          sending,
          librarySeq,
          preparedChats: s.preparedChats.filter((id) => id !== e.group_id),
          liveRuns: Object.fromEntries(Object.entries(s.liveRuns).filter(([, run]) => run.group_id !== e.group_id)),
          groups: s.groups.filter((g) => g.id !== e.group_id),
          active: next,
          member: wasActive || s.member?.group === e.group_id ? null : s.member,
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
          if (state.active === next) actions.fail(errorText(err));
        });
      break;
    }
    case "message": {
      const m = e.message;
      // an @boss (asks carry one too) draws the boss's eye; only asks wait for a decision
      const toBoss = m.kind !== "system" && m.mentions.includes("boss") && m.sender !== "boss";
      set((s) => {
        // one sent from here, whose answer is still on its way
        const mine = m.sender === "boss" ? s.sending[e.group_id]?.find((x) => x.text === m.text) : undefined;
        const fresh = m.id > (s.groups.find((g) => g.id === e.group_id)?.last_message_id ?? 0);
        return {
          ...arrived(s, e.group_id, m, mine),
          unread:
            fresh && m.sender !== "boss"
              ? { ...s.unread, [e.group_id]: Math.min((s.unread[e.group_id] ?? 0) + 1, UNREAD_CAP) }
              : s.unread,
          // Rail: newest id for unread, newest @boss for the "@" badge, open asks for the count.
          groups: listed(s.groups, e.group_id, (g) => (fresh && m.kind !== "system" ? lineOf(m, g) : {})).map((g) =>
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
      // (a question is withdrawn when its thread is closed: a plain message from then on)
      if (m.kind === "ask" || m.sender === "boss" || m.meta?.withdrawn) void refreshAsks(e.group_id).catch(() => {});
      if (reading(e.group_id) && !document.hidden) markSeen(e.group_id);
      const { notify: notifyMode, notifySound } = initialPrefs();
      if (shouldNotifyMessage(m, notifyMode)) {
        if (document.hidden || !reading(e.group_id)) void notify(e.group_id, m, notifySound);
        const unfocused = !atWindow();
        if (unfocused || !reading(e.group_id)) {
          set((s) => ({ attention: { ...s.attention, [e.group_id]: (s.attention[e.group_id] ?? 0) + 1 } }));
        }
        if (unfocused) void requestAttention();
      }
      break;
    }
    // nothing new to read: only a conversation already loaded takes it
    case "aside":
      set((s) => ({
        messages: s.messages[e.group_id]
          ? { ...s.messages, [e.group_id]: upsert(s.messages[e.group_id], e.message) }
          : s.messages,
        groups: listed(s.groups, e.group_id, (g) => lineOf(e.message, g)),
      }));
      break;
    case "member":
      set((s) => ({
        members: { ...s.members, [e.group_id]: sortMembers(upsert(s.members[e.group_id], e.member)) },
        groups: listed(s.groups, e.group_id, (g) => ({
          at_work: withName(g.at_work, e.member.name, e.member.status === "working"),
          waited_for: withName(g.waited_for, e.member.name, waitsOn(e.member)),
          failed: withName(g.failed, e.member.name, e.member.status === "error"),
          stopped: withName(g.stopped, e.member.name, e.member.status === "stopped"),
        })),
      }));
      break;
    case "member_renamed":
      set((s) => renamed(s, e.group_id, e.from, e.to));
      break;
    case "member_removed": {
      const { [liveKey(e.group_id, e.name)]: _run, ...liveRuns } = state.liveRuns;
      set((s) => ({
        liveRuns,
        members: { ...s.members, [e.group_id]: (s.members[e.group_id] ?? []).filter((m) => m.name !== e.name) },
        groups: listed(s.groups, e.group_id, (g) => ({
          at_work: withName(g.at_work, e.name, false),
          waited_for: withName(g.waited_for, e.name, false),
          failed: withName(g.failed, e.name, false),
          stopped: withName(g.stopped, e.name, false),
        })),
      }));
      break;
    }
    case "card":
      set((s) => ({
        cards: { ...s.cards, [e.group_id]: upsert(s.cards[e.group_id], { ...e.card, body_left_out: false }) },
      }));
      break;
    case "run":
      if (e.run.ended_at && inProject(mainOf(state.groups, e.group_id))) void refreshChanges(e.group_id);
      set((s) => {
        const goesOn = e.run.status === "running" && s.liveRuns[liveKey(e.group_id, e.run.member)]?.id === e.run.id;
        return { runSeq: goesOn ? s.runSeq : s.runSeq + 1, liveRuns: withRun(s.liveRuns, e.run) };
      });
      break;
    case "draining":
      set({ draining: true, waitsFor: e.waits_for ?? [] });
      break;
    case "pause":
      set({ pause: e.pause });
      break;
    case "im":
      set({ im: e.channels });
      break;
    case "quota":
      set((s) => ({ quota: { ...s.quota, [e.snapshot.engine]: e.snapshot } }));
      break;
    case "usage_settings":
      set({ usageSettings: e.settings });
      break;
    case "remote_host":
      set({ remoteHost: e.host });
      break;
    case "library":
      set((s) => ({ librarySeq: { ...s.librarySeq, [e.group_id]: (s.librarySeq[e.group_id] ?? 0) + 1 } }));
      break;
    case "remote_hosts":
      hostsChanged(e.hosts);
      break;
    case "remote_event": {
      const inner = e.event;
      // a paired computer's own handing over, pause, IM and remote control are none of this app's business
      if (
        inner.kind !== "draining" &&
        inner.kind !== "pause" &&
        inner.kind !== "im" &&
        !inner.kind.startsWith("remote")
      )
        applyEvent(remoteEvent(inner, e.host));
      break;
    }
  }
}

/** The paired computers changed: one that came online is read again (it may have changed while
 *  away); the groups of one that was forgotten go. */
function hostsChanged(hosts: RemoteHost[]) {
  const before = state.hosts;
  set({ hosts });
  const back = hosts.filter((h) => h.state === "online" && before.find((b) => b.id === h.id)?.state !== "online");
  for (const host of back) rememberTails(host.id);
  const gone = state.groups.filter((g) => g.host !== undefined && !hosts.some((h) => h.id === g.host));
  for (const g of gone) applyEvent({ kind: "group_removed", group_id: g.id });
  if (back.length) {
    const keep = Object.entries(state.liveRuns).filter(
      ([, run]) => !back.some((h) => h.id === groupRef(run.group_id).host),
    );
    set({ liveRuns: Object.fromEntries(keep), runSeq: state.runSeq + 1 });
    void actions.reload().catch((err) => actions.fail(errorText(err)));
  }
}

// the window comes up on a group: what waited there is seen
whenBack(() => {
  if (state.active !== null && reading(state.active)) lookedAt(state.active);
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.active !== null) {
    if (reading(state.active)) markSeen(state.active);
    void refreshChanges(state.active);
  }
});

async function notify(groupId: number, m: Message, sound: boolean) {
  if (!inTauri) return;
  const g = state.groups.find((x) => x.id === groupId);
  const group = g ? chatName(state.groups, g) : "Quattro";
  const notice = {
    title: `${m.sender} · ${group}`,
    body: m.text.slice(0, 200),
    sound,
    place: { group: groupId, message: m.id },
  };
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("notify", { notice }).catch(() => undefined);
}

// ------------------------------------------------------------------ derived

/** A member without what it does at the moment. */
export type Teammate = Omit<Member, "action" | "activity">;
const teams = new Map<number, Teammate[]>();
const sameMate = (a: Teammate, b: Teammate) =>
  a === b ||
  (Object.keys(b) as (keyof Member)[]).every(
    (k) => k === "action" || k === "activity" || a[k as keyof Teammate] === b[k as keyof Teammate],
  );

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

/** Members at work right now, the lead first (the typing row shows them and their current step). */
export function workingMembers<M extends Teammate>(members: M[]): M[] {
  return members.filter((m) => m.status === "working").sort((a, b) => Number(b.is_lead) - Number(a.is_lead));
}
