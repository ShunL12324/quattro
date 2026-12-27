// Types mirror crates/quattro/src/model.rs; the client wraps the daemon's HTTP API.
import { type StatsRange, type TokenStats } from "../features/stats/types";
import { tDynamic } from "../i18n";

export type Engine = "claude" | "codex" | "agy";
export const ENGINES: [Engine, string][] = [
  ["claude", "Claude Code"],
  ["codex", "Codex"],
  ["agy", "Antigravity"],
];
export const STATUSES = ["todo", "doing", "done"] as const;
export type CardStatus = (typeof STATUSES)[number];
export type CardFlag = "blocked" | "needs";

export interface Group {
  /** The app's key for the group: the daemon's id, or for another computer's group a key made
   *  from that computer and its id there (see remoteKey). */
  id: number;
  /** The paired computer the group lives on (its id in the local daemon); absent: this computer. */
  host?: number;
  name: string;
  cwd: string;
  /** The IM channel the group is on ("wechat"); at most one per group. */
  im_channel?: string | null;
  created_at: string;
  /** Only in the list response: newest message id, and how many messages wait on the boss. */
  last_message_id?: number;
  /** This daemon can return messages and decisions with the group detail. */
  conversation_snapshot?: boolean;
  /** Other senders' IDs in the most recent page, when requested for the rail. */
  unread_ids?: number[];
  /** newest message mentioning @boss (rail "@" badge while unread) */
  last_mention_id?: number;
  waiting?: number;
  /** A project can have threads: every one here; not one on a paired computer with an older version. */
  threads?: boolean;
  /** The project this thread belongs to (its main group); absent on a project itself. */
  project?: number;
  /** A thread's title (its `name` holds the project's too). */
  title?: string;
  /** Where the thread was split off: the thread and its message (null: as it was as a whole). `whole`:
   *  its lead brought its memory along, not only what was said around that point. */
  origin?: { thread: number; message: number | null; whole?: boolean } | null;
  /** The thread is done; `result` says in one line how it ended. */
  closed_at?: string | null;
  result?: string | null;
  /** Only in the list response (kept up to date by the store): the last
   *  thing said, also while working; when the last message came; who is at work, and who waits for something. */
  last_line?: { who: string; text: string } | null;
  last_at?: string | null;
  at_work?: string[];
  waited_for?: string[];
  /** Kept the same way: whose last turn failed, and whom somebody stopped (absent from an older daemon). */
  failed?: string[];
  stopped?: string[];
  /** On a project: here a thread is the task, and its cards are steps. Off, or absent
   *  from an older daemon: threads and cards as they were. */
  thread_tasks?: boolean;
  /** On a thread of such a project: what it is for and how it stands. In the lists, with the thread
   *  itself, and by the event `work`; a `group` event comes without it: keep the last one. */
  work?: ThreadWork;
  /** On a project: which of its open chats change the same files. Comes the same ways as `work` (event `shares`);
   *  absent from an older daemon. */
  shares?: Shares[];
  /** Only in the app: a new thread the boss has not said the first words of (lib/threads.ts, draftThread). */
  draft?: boolean;
}

/** How a thread stands, worked out by the daemon; the first that applies:
 *  - `done`: closed, with `result`
 *  - `asks`: a question to the boss is open (`waiting` counts them)
 *  - `working`: somebody works, or their turn is about to begin
 *  - `waits`: nobody works, but something is awaited: another thread (`waiting_on`), a wake-up, a
 *    running program
 *  - `stopped`: it stands still although its owner was reminded once (not sent yet: the next version)
 *  - `idle`: none of these, a talk that rests. */
export type ThreadState = "idle" | "working" | "waits" | "asks" | "stopped" | "done";

/** Two open chats of a project whose tasks change the same files, on the tasks' own branches: the ids (the
 *  project's own for Headquarters), and how many files. Also where one waits on the other. */
export interface Shares {
  threads: [number, number];
  files: number;
}

export interface ThreadWork {
  /** What is to come out of it; "" until the owner or the boss says so. */
  goal: string;
  /** The same in one sentence, as the goal says it; null when it does not, absent from an older daemon. */
  outcome?: string | null;
  /** The member who answers for it (the thread's `is_lead` member). */
  owner: string;
  state: ThreadState;
  /** Since when it is in that state. */
  since: string;
  /** The last progress anybody noted, in their words: the line that says where it stands. */
  note: { who: string; text: string; at: string } | null;
  /** Its steps (cards without subtasks). */
  steps: { done: number; total: number };
  /** The members with a step they could be at work on (not finished or handed in, waiting on no other); absent
   *  from an older daemon. */
  holders?: string[];
  /** Threads it waits on, and of those the ones still open. */
  after: number[];
  waiting_on: number[];
  /** While nobody is at work there: a member's latest message that names the boss, unanswered so far, and how it
   *  begins. Absent without one and from an older daemon. */
  to_boss?: { message: number; who: string; text: string } | null;
  /** While nobody is at work there: what holds up a blocked task of it, in the words of whoever reported it, else
   *  the task's title. Absent without one and from an older daemon. */
  blocked?: string | null;
  /** The result its owner stated, while nothing new came after it: the work is finished, and the thread stays open
   *  until the boss closes it. Absent without one and from an older daemon. */
  reached?: { text: string; message: number; by: string; at: string } | null;
}

/** A diff, cut where it is very long, and how many lines all of it adds and removes: null for a merge, absent from
 *  an older daemon. */
export interface DiffText {
  text: string;
  added?: number | null;
  removed?: number | null;
}

/** What a member's message says about the work. All but `note` wake whom they are for. */
export type StepKind = "finished" | "question" | "answer" | "sent_back" | "problem" | "note";

export interface Member {
  id: number;
  group_id: number;
  name: string;
  /** One or two words for its job, shown beside the name ("" without one); absent from an older
   *  daemon, which cannot set one or rename a member. */
  title?: string;
  /** Who the app draws for it (design/figures.ts), kept for the project; absent from an older daemon. */
  figure?: string;
  role: string;
  engine: Engine;
  model: string | null;
  effort: string | null;
  instructions: string;
  is_lead: boolean;
  session_id: string | null;
  status: "idle" | "working" | "error" | "stopped";
  activity: string;
  /** The same as an action and its target, when the engine said which; null when idle. */
  action?: Action | null;
  /** What an idle member ended its turn waiting for; null when it waits for nothing (or is not idle). */
  waiting?: Waiting | null;
  cursor: number;
  created_at: string;
  /** The tokens of all its finished turns (the running one's come with the live run); null when none
   *  reported any, absent from an older daemon. */
  tokens_total?: number | null;
  /** When it last worked in this thread; null when never, absent from an older daemon. */
  last_turn_at?: string | null;
}

/** What an idle member waits for. Priority when several apply: wake-up > card > process.
 *  `review` (a card handed back to the lead) and `boss` (a decision for the boss) come with #card-202.
 *  Before them all: it has messages, but its turn waits for a place, as memory is short (`memory`) or
 *  as many run as may (`place`). */
export interface Waiting {
  kind: "wakeup" | "card" | "process" | "review" | "boss" | "memory" | "place";
  /** wakeup: its note · card, review, boss: the card's title · process: program and subcommand ("cargo build"). */
  what: string;
  /** When the wake-up was set, the process started or the card wait was first seen. */
  since: string;
  /** A time wake-up only: when it fires. */
  until: string | null;
  wakeup: number | null;
  card: number | null;
  pid: number | null;
}

/** One step of a member's turn: the kind (the icon and verb) and its target, whole (shorten it in
 *  the view). `think` and `write` (the answer being written) are not steps of their own. */
export interface Action {
  kind: "read" | "edit" | "run" | "search" | "web" | "write" | "think" | "tool";
  /** File, command, query or address; for `tool`, the tool's name and main argument. */
  target: string;
  /** Since when a member is on it (only on `Member.action`; not from an older daemon). */
  since?: string;
}

/** A decision's options (`quattro ask --option`): show `prompt` and a button per option. */
export interface Ask {
  /** The question and its context as the lead wrote them (`text` adds the options, for old views). */
  prompt: string;
  options: { id: string; label: string }[];
  /** The id of the option the lead recommends. */
  recommended: string | null;
}

export interface Message {
  id: number;
  group_id: number;
  sender: string;
  text: string;
  mentions: string[];
  /** ask = a decision request to the boss (`quattro ask`), shown under 待你决定 until answered */
  /** aside = said by a member while it works: wakes nobody and counts as nothing new */
  kind: "chat" | "system" | "ask" | "aside";
  reply_to: number | null;
  attachments: string[];
  /**
   * A system notice's code and values (lib/notice.ts); on a boss message written on an IM channel,
   * `via` (and `voice` for a transcript); on a message the lead pushed to the boss's IM, `im`.
   */
  meta?: {
    code?: string;
    params?: Record<string, unknown>;
    via?: string;
    voice?: boolean;
    im?: string;
    /** Said about the work, not only in the chat: what, the step (absent: the whole thread), and for an
     *  answer the question's message. */
    step?: { kind: StepKind; card?: number; answers?: number };
    /** The boss's message now stands in another thread (its text stays here, for the line that says so) … */
    moved_to?: { thread: number; message: number };
    /** On a message of the boss's in the main chat: the front desk cannot tell where it belongs. One to
     *  three open threads, and what a new one would be called (`null`: named from the message). Gone once
     *  it is moved or stays (`moveMessage` with `{ thread }`, or `{}` for the new one; `stayHere`). */
    where?: { threads: number[]; title: string | null };
    /** … and there, where it was first said. */
    moved_from?: { thread: number; message: number };
    /** A question to the boss taken back when its thread was closed (its kind is chat from then on). */
    withdrawn?: boolean;
    /** Written by another group's lead (sender `lead@<group>`); computer null: the one this group is on. */
    from?: { group: string; lead: string; computer: string | null };
    /** The sender's copy of a message to other groups: each target (`group` or `group@computer`) and how far it got. */
    to?: { address: string; state: RelayState; error?: string }[];
  } | null;
  created_at: string;
  /** The sender's turn that posted it (a member's message written while it worked): `api.run`. */
  run_id?: number | null;
  /** A decision asked with options; null for older decisions (show their text). */
  ask?: Ask | null;
  /** The boss's pick when this answers a decision with options. */
  answer?: { ask: number; choice: string } | null;
  /** Written here: the id it was shown under before the daemon gave it its own, so its row stays the same. */
  local?: number;
}

/** Ids from here on are this app's own, of messages the daemon has not taken yet (newer than all it has). */
export const UNSENT = 2 ** 52;

/** How far a message to another group got: delivered (there), sent (to a paired computer that is
 *  online), held (until that computer is back), failed. */
export type RelayState = "delivered" | "sent" | "held" | "failed";

export interface Card {
  id: number;
  group_id: number;
  title: string;
  body: string;
  /** A done card of a group's list comes without its body (`light`): `body` is empty, `card()` has it. */
  body_left_out?: boolean;
  /** What people have when it is done, in one sentence, and what they can see come true on the way: read out of
   *  the body, also when that is left out. Null / empty when it says none; absent from an older daemon. */
  outcome?: string | null;
  checkpoints?: { text: string; done: boolean; at: string | null }[];
  /** What came of it: the first line of the message that handed it in, plain. Null until then, and once it is
   *  sent back, taken up again or dropped. */
  result?: { text: string; message: number; by: string; at: string } | null;
  status: CardStatus;
  flags: CardFlag[];
  assignee: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  /** What is open on this step; null when nothing is, absent from an older daemon. `finished` waits for
   *  the owner to accept it (done) or send it back; `sent_back`: its member goes on with it. */
  open?: {
    kind: "finished" | "question" | "problem" | "sent_back";
    by: string;
    message: number;
    at: string;
    /** The first line of that message, plain and cut short; absent on older entries. */
    text?: string;
  } | null;
  /** The message of the boss's open question that belongs to this step; null when none is open. */
  asks?: number | null;
  /** Why it was dropped. Its status is `done`, but it is not finished work; null for any other card. */
  dropped?: string | null;
  /** The card this one is a subtask of (one level only). A parent's status is derived from its subtasks. */
  parent?: number | null;
  /** Its subtasks, ascending. */
  children?: number[];
  /** Cards it waits on (all of them). */
  after?: number[];
  /** Of those, the ones not done yet: it can start when this is empty. */
  waiting_on?: number[];
  /** Cards that wait on this one. */
  unblocks?: number[];
  /** Tokens of the turns that worked on it (a parent's include its subtasks'); null when none. */
  usage?: (Tokens & { runs: number }) | null;
}

/** Tokens as the engine reports them; `input` is new input only, cache reads and writes apart. */
export interface Tokens {
  input: number;
  cache_read: number;
  cache_write: number;
  output: number;
}

export interface Run {
  id: number;
  group_id: number;
  member_id: number;
  member: string;
  engine: Engine;
  started_at: string;
  ended_at: string | null;
  status: "running" | "ok" | "failed" | "stopped";
  error: string | null;
  log_path: string;
  /** Steps taken so far (each tool call is one). */
  steps: number;
  /** Files its steps changed: absolute paths with `/`, in the order first changed; the member's own
   *  scratch folder left out. */
  files: string[];
  /** Tokens used so far; null when the engine reports none. */
  tokens?: Tokens | null;
  /** How full the context is; `size` when known. */
  context?: { used: number; size: number | null } | null;
  /** The card it worked on, when that is clear (the member's one card in progress, or the one it
   *  started during the turn). */
  card_id?: number | null;
  /** Its latest steps (5 at most), newest last. */
  recent?: Action[];
}

export interface ModelInfo {
  id: string;
  label: string;
  description: string | null;
  default: boolean;
  /** Reasoning efforts this model accepts; empty when the engine has none for it. */
  efforts: string[];
  default_effort: string | null;
}

/** A document of a group's library (crates/quattro/src/library.rs, Doc). */
export interface LibraryDoc {
  /** Its path inside the library, with `/` (`rules/taste.md`). */
  name: string;
  summary: string;
  /** Who changed it last, when known. */
  by: string | null;
  updated_at: string;
  size: number;
}
/** A library search match (`GET /library/search`): the document and matched lines (`[1-based line, text]`). */
export interface LibrarySearchHit {
  doc: LibraryDoc;
  lines: [number, string][];
}

/** A document read: its body below the header (`text` null when not text or too large). */
export interface LibraryRead extends LibraryDoc {
  path: string;
  text: string | null;
  /** Larger than a body is returned: `text` is null for that, not because it is not text. */
  too_large?: boolean;
}
/** One step of a library batch: move or rename a document (with its versions), or remove it. */
export type LibraryOp = { op: "move"; from: string; to: string } | { op: "remove"; name: string };
/** A batch's undo as the daemon returns it (its own ops, e.g. `recover` with a version, `move` with
 *  `expected`): posted back unchanged. */
export type LibraryUndo = { ops: Record<string, unknown>[] };
/** An earlier version of a document, kept on every change. */
export interface LibraryVersion {
  id: string;
  saved_at: string;
  size: number;
}

/** How much of an engine's allowance is used (Codex, Antigravity; #663/#664), per account. */
export interface QuotaSnapshot {
  engine: Engine;
  plan: string | null;
  credits: number | null;
  windows: QuotaWindow[];
  /** It can run no turns now; `limited_until` may be unknown. */
  limited: boolean;
  limited_until: string | null;
  observed_at: string;
  /** From the user's own script (#1077); `error`: why its last run gave nothing (older numbers). */
  script?: boolean;
  error?: DaemonError;
}

/** An error the daemon keeps with something else it says. */
export interface DaemonError {
  code: string | null;
  params: Record<string, unknown>;
  error: string;
}

/** `~/.quattro/settings.json` as the daemon reads it: the engines' usage scripts. */
export interface UsageSettings {
  path: string;
  exists: boolean;
  /** `script`: a path, or a program and its arguments; `every`: seconds. */
  scripts: Partial<Record<Engine, { script: string[]; every: number }>>;
  /** A mistake in the file: what it said before still counts. */
  error: DaemonError | null;
  /** How to write one, in Markdown (only when asked for, not in events). */
  guide?: string;
}

/** A usage window: "5h" or "weekly" (any other label shown as it is), used 0–100 %. */
export interface QuotaWindow {
  /** A model group (Antigravity's "Gemini Models"); null for the engine's main limit. */
  group: string | null;
  window: string;
  /** null: an amount without a total. */
  used_pct: number | null;
  resets_at: string | null;
  /** What a script says beside it. */
  unit?: "tokens" | "usd" | "requests" | "percent";
  used?: number;
  limit?: number;
  remaining?: number;
}

export type DaemonEvent =
  | { kind: "group"; group: Group }
  | { kind: "group_removed"; group_id: number }
  /** A thread's goal, owner, state or steps changed (whole; projects with `thread_tasks`). */
  | { kind: "work"; group_id: number; work: ThreadWork }
  /** Which chats of a project change the same files (whole; `group_id`: the project). */
  | { kind: "shares"; group_id: number; shares: Shares[] }
  | { kind: "message"; group_id: number; message: Message }
  /** Words a member said while working (kind `aside`). */
  | { kind: "aside"; group_id: number; message: Message }
  | { kind: "member"; group_id: number; member: Member }
  | { kind: "member_removed"; group_id: number; name: string }
  /** Comes before the member itself under its new name (lib/rename.ts). */
  | { kind: "member_renamed"; group_id: number; from: string; to: string }
  | { kind: "card"; group_id: number; card: Card }
  /** A card's owner gave it to the lead: its work is handed in. */
  | { kind: "handed_back"; group_id: number; card: number; member: string }
  | { kind: "run"; group_id: number; run: Run }
  /** The daemon is handing over to a newer one: running turns finish, nothing new starts. */
  | { kind: "draining"; waits_for?: string[] }
  /** The boss paused a project or everything, went on, or more members wait for it. */
  | { kind: "pause"; pause: Paused }
  /** An IM channel changed (login, push window, groups on it). */
  | { kind: "im"; channels: ImStatus[] }
  /** A document of a group's library was added, changed, removed or restored. */
  | { kind: "library"; group_id: number }
  /** This computer's remote control changed (switch, code, requests, devices). */
  | { kind: "remote_host"; host: RemoteHostStatus }
  /** The computers this one is paired with changed (or how each is). */
  | { kind: "remote_hosts"; hosts: RemoteHost[] }
  /** An engine's allowance changed (Codex, Antigravity). */
  | { kind: "quota"; snapshot: QuotaSnapshot }
  | { kind: "usage_settings"; settings: UsageSettings }
  /** An event of a paired computer, as it sent it (group ids are its own). */
  | { kind: "remote_event"; host: number; event: DaemonEvent };

/** What the boss has paused on this computer (GET /api/pause). */
export interface Paused {
  /** Since when everything is. */
  all: string | null;
  projects: { project: number; since: string }[];
  /** The members of paused projects who go on or wake when it ends. */
  waiting: { project: number; members: number }[];
}

/** A device that entered this computer's join code and waits to be allowed. */
export interface RemoteRequest {
  id: number;
  name: string;
  os: string;
  address: string;
  at: string;
}
/** A device paired with this computer. */
export interface RemoteDevice {
  id: number;
  name: string;
  os: string;
  paired_at: string;
  last_seen: string | null;
  online: boolean;
}
/** This computer as a host: whether others may use its groups, and who does (GET /api/remote/host). */
export interface RemoteHostStatus {
  enabled: boolean;
  port: number | null;
  /** Where the others reach it, best first. */
  addresses: string[];
  name: string;
  invite: { code: string; expires_at: string } | null;
  requests: RemoteRequest[];
  devices: RemoteDevice[];
}
export type RemoteState = "connecting" | "waiting_approval" | "online" | "offline" | "failed";
/** Another computer whose groups this one uses (GET /api/remote/hosts). */
export interface RemoteHost {
  id: number;
  name: string;
  address: string;
  state: RemoteState;
  since: string;
  /** not_found · code_wrong · code_expired · denied · revoked · unreachable · other_network */
  error: string | null;
}

/** Another computer's groups share the app's group keys with this one's: theirs are negative. */
const HOST_SPAN = 1_000_000;
export const remoteKey = (host: number, id: number) => -(host * HOST_SPAN + id);
/** A project's thread that has not begun: the daemon does not know it yet, so what is asked for it is
 *  answered by its project (groupRef drops the fraction). `n`: 0 for the first, 1 for another beside it … */
export const draftKey = (project: number, n = 0) => project + Math.sign(project) * 2 ** -(n + 1);
/** Where a group key points: this computer (host null) or a paired one, and the id there. */
export function groupRef(key: number): { host: number | null; id: number } {
  if (key >= 0) return { host: null, id: Math.trunc(key) };
  return { host: Math.floor(-key / HOST_SPAN), id: Math.trunc(-key % HOST_SPAN) };
}
/** The key of group `id` as the computer of group `key` numbers it. */
export const sibling = (key: number, id: number) => {
  const { host } = groupRef(key);
  return host === null ? id : remoteKey(host, id);
};
export const isRemote = (key: number) => key < 0;

/** A paired computer's reply or event as the app keys it: every `group_id` becomes the app's key. */
export function relabel<T>(value: T, host: number): T {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, k === "group_id" && typeof x === "number" ? remoteKey(host, x) : walk(x)]),
    );
  };
  return walk(value) as T;
}
const remoteShares = (shares: Shares[], host: number): Shares[] =>
  shares.map((s) => ({ ...s, threads: [remoteKey(host, s.threads[0]), remoteKey(host, s.threads[1])] }));
/** What a paired computer's thread waits for, by the app's keys (a card's `waiting_on` are cards: they stay). */
const remoteWork = (work: ThreadWork, host: number): ThreadWork => ({
  ...work,
  after: work.after.map((id) => remoteKey(host, id)),
  waiting_on: work.waiting_on.map((id) => remoteKey(host, id)),
});
/** A paired computer's group as the app keys it. */
export const remoteGroup = (g: Group, host: number): Group => ({
  ...g,
  id: remoteKey(host, g.id),
  host,
  ...(g.project !== undefined && { project: remoteKey(host, g.project) }),
  ...(g.shares && { shares: remoteShares(g.shares, host) }),
  ...(g.work && { work: remoteWork(g.work, host) }),
  ...(g.origin && { origin: { ...g.origin, thread: remoteKey(host, g.origin.thread) } }),
});
/** A paired computer's event as the app keys it. */
export function remoteEvent(e: DaemonEvent, host: number): DaemonEvent {
  if (e.kind === "group") return { kind: "group", group: remoteGroup(e.group, host) };
  const event = relabel(e, host);
  if (event.kind === "shares") return { ...event, shares: remoteShares(event.shares, host) };
  if (event.kind === "work") return { ...event, work: remoteWork(event.work, host) };
  return event;
}

/** A step of logging in to an IM channel. */
export type ImLoginStep = { state: "qr"; svg: string } | { state: "scanned" } | { state: "need_code" };

/** An IM channel as the daemon reports it (crates/quattro/src/im/mod.rs, Status). */
export interface ImStatus {
  id: string;
  name: string;
  logged_in: boolean;
  /** The login expired: scan again. */
  stale: boolean;
  /** The boss has written within the window, so pushes go out. */
  window_open: boolean;
  /** When the window closes (epoch ms). */
  window_ends_at: number | null;
  sent: number;
  budget: number | null;
  /** Pushes held until the boss writes again. */
  held: number;
  /** The group the boss writes to from the channel. */
  focus: number | null;
  groups: number[];
  lang: string;
  /** A login in progress, or the last one's error. */
  login: { step: ImLoginStep | null; error: string | null; active: boolean } | null;
}

export interface MemberConfig {
  /** `configure` only: another name. */
  name?: string;
  title?: string;
  figure?: string;
  role?: string;
  engine?: Engine;
  model?: string;
  effort?: string;
  instructions?: string;
}

export const inTauri = "__TAURI_INTERNALS__" in window;

/** How many runs a member page lists at a time. */
export const RUNS_PAGE = 20;

/** An error's text, in the language in use (keep the error, call this when rendering). A request
 * that never reached the daemon reads as such, not as the browser's "Failed to fetch". */
export const errorText = (e: unknown): string =>
  unreachable(e) ? unreachableError().message : e instanceof Error ? e.message : String(e ?? "");

/**
 * Whether a request failed because the daemon could not be reached (it is restarting, handing over
 * to a new version, or gone): fetch then rejects with a TypeError ("Failed to fetch" in Chromium and
 * WebView2, "NetworkError when attempting to fetch resource." in Firefox, "Load failed" in WebKit).
 */
export const unreachable = (e: unknown): boolean => e instanceof TypeError;

/** A change the daemon could not take because it was unreachable, said in the app's language. */
export const unreachableError = () =>
  new ApiError("daemon_unreachable", {}, "Can't reach the daemon; it is reconnecting. Try again in a moment.");

/** How soon a lost event stream is opened again, at the daemon's current address. */
const RECONNECT_MS = 1_000;

/** A lost connection makes the desktop shell start the daemon again once it has been gone this long
 * (a handover's new daemon is up within seconds, a crashed one never comes back by itself)... */
export const REVIVE_AFTER_MS = 8_000;
/** ...and again at most this often while it stays gone. */
export const REVIVE_EVERY_MS = 15_000;

/** Whether to ask the shell to start the daemon now: lost since `lostAt`, last asked at `lastTry`. */
export const shouldRevive = (lostAt: number | null, lastTry: number | null, now: number): boolean =>
  lostAt !== null && now - lostAt >= REVIVE_AFTER_MS && (lastTry === null || now - lastTry >= REVIVE_EVERY_MS);

/** How long a read waits for the daemon to come back before it gives up (a handover takes seconds). */
const WAIT_FOR_DAEMON_MS = 120_000;

/**
 * An error from the daemon (or the desktop shell). One the app knows by its code is said in the app's
 * language (the errors namespace); others keep the daemon's English text (engine output, internal errors).
 */
export class ApiError extends Error {
  constructor(
    readonly code: string | null,
    readonly params: Record<string, unknown>,
    readonly fallback: string,
    readonly status?: number,
  ) {
    super();
    // said in the language in use whenever it is read: an error kept in state follows a switch
    Object.defineProperty(this, "message", {
      get: () => (this.code && tDynamic(`errors:${this.code}`, this.params)) || this.fallback,
    });
  }

  /** From an error body: `{ error, code?, params? }` as JSON, or plain text. */
  static from(body: string, status?: number): ApiError {
    try {
      const v = JSON.parse(body);
      if (v && typeof v === "object") return new ApiError(v.code ?? null, v.params ?? {}, v.error ?? body, status);
    } catch {
      // plain text
    }
    return new ApiError(null, {}, body, status);
  }
}

/** A kept error's text, in the language in use. */
export const daemonErrorText = (e: DaemonError) => new ApiError(e.code, e.params, e.error).message;

/** Where the daemon is and the token its API needs (null: an older daemon that has none). */
export interface Daemon {
  url: string;
  token: string | null;
}

/** The daemon's token as it is now (the desktop shell reads it again from `~/.quattro/token`). */
async function currentToken(): Promise<string | null> {
  if (!inTauri) return null;
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string | null>("daemon_token");
}

/** Resolves the daemon, starting it through the desktop shell when needed. */
export async function connect(): Promise<Daemon> {
  if (inTauri) {
    const { invoke } = await import("@tauri-apps/api/core");
    try {
      return await invoke<Daemon>("ensure_daemon");
    } catch (e) {
      throw ApiError.from(String(e));
    }
  }
  // in a plain browser, ?daemon=PORT&token=TOKEN pick the daemon (used by the UX test environments)
  const q = new URLSearchParams(location.search);
  const port = q.get("daemon");
  const token = q.get("token");
  if (port && /^\d+$/.test(port)) return { url: `http://127.0.0.1:${port}`, token };
  return { url: import.meta.env.VITE_QUATTRO_URL ?? "http://127.0.0.1:47821", token };
}

export interface EngineStatus {
  id: Engine;
  available: boolean;
  missing: boolean;
  error: string | null;
}

/** How an engine is started (#673/#674): the program, extra arguments and environment. */
export interface LaunchConfig {
  /** null: the engine's own program, found on PATH. */
  executable: string | null;
  /** Saved as a list; sent as one line, split on blanks ('…' or "…" keep them). */
  args: string[] | string;
  /** A secret's value comes back null (only its name); sending null keeps the saved one. */
  env: { key: string; value: string | null; secret?: boolean }[];
  /** The extra arguments right after the program, before Quattro's (a wrapper's own). */
  args_first?: boolean;
  /** Started through the user's login shell (the program may be an alias or a function there). */
  shell?: boolean;
}

/** The command an engine would run, with member-specific parts as <placeholders>. */
export interface LaunchPreview {
  argv: { value: string; from: "quattro" | "user" | "placeholder" | "shell"; required: boolean }[];
  env: { key: string; value: string; masked: boolean; from: "quattro" | "user" | "daemon" }[];
  cwd: string;
  /** The program as found on PATH; null when not found, or run through the login shell. */
  resolved: string | null;
  /** The folders looked in, when the program was not found. */
  searched?: string[];
  /** The user's login shell, which may run the command (null on Windows). */
  shell: string | null;
  /** Remarks on how the engine starts: a code the app translates, its params, the English text. */
  notes: { code: string; params: Record<string, string>; text: string }[];
}

export interface EngineLaunch {
  config: LaunchConfig;
  preview: LaunchPreview;
  /** After a save: the first line of `<program> --version` (null: it printed none). */
  version?: string | null;
  /** After a save: whether the engine works with the new command (it listed its models). */
  available?: boolean;
  /** After a save: why the engine does not work with it. */
  probe_error?: string | null;
}

/** Where a repository is hosted on the web (GitHub / GitLab), when detected by the daemon. */
export interface RepoWeb {
  kind: "github" | "gitlab";
  base: string;
}

/** One repository under a group's directory (see the daemon's changes.rs). */
export interface ChangeRoot {
  path: string;
  name: string;
  kind: "repo" | "nested" | "submodule" | "worktree";
  branch: string;
  base: string | null;
  /** `added` / `removed`: the file's changed lines (null for binary files or when git can't count them;
   *  older daemons leave them out). */
  files: { path: string; status: string; added?: number | null; removed?: number | null }[];
  /** Every file the branch changed since it left `base`, committed or not, counted from there to now (its
   *  diff: `changed`). Only for a worktree; older daemons leave it out. */
  changed?: ChangeRoot["files"];
  /** The first 30 commits not yet in `base`. */
  ahead: Commit[];
  /** How many there are in all (older daemons leave it out: then 30 may mean more). */
  ahead_total?: number;
  recent: Commit[];
  /** Hosted repository web page, omitted when the remote is not GitHub/GitLab or on an older daemon. */
  web?: RepoWeb;
  /** True when `branch` exists on the linked remote. */
  pushed?: boolean;
  /** The project's card a worktree was made for, and the thread it is a step of (none: the main chat's), as
   *  its computer numbers it (`sibling`). */
  card?: number;
  thread?: number;
  /** The branch's files, committed too, that branches of these other open threads change as well. */
  shared?: { path: string; threads: number[] }[];
}
/** A check a member ran: passed with `code` 0. */
export interface Pass {
  member: string;
  /** The command in a few words. */
  what: string;
  /** When it ended (unix seconds), and how long it took. */
  at: number;
  took: number;
  code: number;
}
/** What the daemon saw for a card when it was handed in, merged or closed. */
export interface Proof {
  card: number;
  moment: "handed_in" | "merged" | "merge_refused" | "closed";
  by: string;
  at: string;
  /** What its branch had beside the branch it left; null: the card had no branch. */
  since: {
    base: string;
    commits: { id: string; subject: string }[];
    files: { path: string; added: number | null; removed: number | null }[];
  } | null;
  /** On exactly these files, the newest first. */
  checks: Pass[];
}
export interface Commit {
  sha: string;
  subject: string;
  when: string;
  /** ISO 8601 commit time (shown relative, in the app's language); older daemons send only `when`. */
  committed_at?: string;
}
export interface GraphRef {
  kind: "head" | "branch" | "remote" | "tag";
  name: string;
  head?: boolean;
  owner?: string;
  /** True on a local branch ref when that branch exists on the linked remote. */
  pushed?: boolean;
}
export interface GraphCommit {
  sha: string;
  short: string;
  parents: string[];
  subject: string;
  author: string;
  committed_at: string;
  refs: GraphRef[];
  is_head?: boolean;
}
export interface GraphWorktree {
  path: string;
  branch: string;
  owner?: string;
  head: string;
  pushed?: boolean;
}
export interface GraphRootOption {
  path: string;
  name: string;
  kind: "repo" | "nested" | "submodule" | "worktree";
}
export interface Graph {
  root: string;
  root_name: string;
  roots: GraphRootOption[];
  head: string | null;
  worktrees: GraphWorktree[];
  commits: GraphCommit[];
  has_more: boolean;
  next_before: string | null;
  web?: RepoWeb;
}
/** One entry of a folder in the group's directory (the 文件 tab's tree). */
export interface TreeEntry {
  name: string;
  /** Relative to the group's directory, with `/`. */
  path: string;
  dir: boolean;
  size: number | null;
}
/** A file of the group's directory: `text` is null when it is too large or not text. */
export interface FilePreview {
  path: string;
  size: number;
  text: string | null;
}

export class Api {
  constructor(
    /** Changes when a daemon that took over listens on another port (see `locate`). */
    public base: string,
    private token: string | null,
  ) {}

  private async call<T>(method: string, path: string, body?: unknown, raw?: Blob, signal?: AbortSignal): Promise<T> {
    const send = () =>
      fetch(this.base + path, {
        method,
        signal,
        headers: {
          ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
          ...(raw
            ? { "content-type": "application/octet-stream" }
            : body === undefined
              ? {}
              : { "content-type": "application/json" }),
        },
        body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      });
    let res: Response;
    try {
      res = await send();
    } catch (e) {
      if (signal?.aborted || !unreachable(e)) throw e;
      // a change is not sent again: it may have reached the daemon before the connection went;
      // a read waits for the daemon to be back (the title bar says it is reconnecting) and asks again
      if (method !== "GET") throw unreachableError();
      res = await this.whenBack(send, signal);
    }
    if (res.status === 401 && (await this.renewToken())) res = await send();
    const text = await res.text();
    if (!res.ok) throw ApiError.from(text, res.status);
    if (res.headers.get("content-type")?.startsWith("text/plain")) return text as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      return text as T;
    }
  }

  /** Sends a read again until the daemon answers: after a short pause, then less often, at the
   * daemon's current address (a new daemon may listen elsewhere); gives up after a while. */
  private async whenBack(send: () => Promise<Response>, signal?: AbortSignal): Promise<Response> {
    const until = Date.now() + WAIT_FOR_DAEMON_MS;
    for (let pause = 300; ; pause = Math.min(pause * 2, 3000)) {
      if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
      await new Promise<void>((done, reject) => {
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          done();
        }, pause);
        const onAbort = () => {
          clearTimeout(timer);
          reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      await this.locate();
      if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
      try {
        return await send();
      } catch (e) {
        if (signal?.aborted || !unreachable(e)) throw e;
        if (Date.now() > until) throw unreachableError();
      }
    }
  }

  /** After a refusal: takes the daemon's token anew; true when it changed (a daemon of this
   * version took over from an older one, which had none). */
  private async renewToken(): Promise<boolean> {
    const fresh = await currentToken().catch(() => null);
    if (!fresh || fresh === this.token) return false;
    this.token = fresh;
    return true;
  }

  /** Takes the daemon's address and token as the desktop shell gave them. */
  private reach(d: Daemon) {
    this.base = d.url;
    this.token = d.token;
  }

  /** After a lost connection: where the daemon is now and its token, as the desktop shell reads
   * them (a daemon that took over may have had to take another port). */
  private async locate(): Promise<void> {
    if (!inTauri) return;
    const { invoke } = await import("@tauri-apps/api/core");
    const d = await invoke<Daemon>("daemon_address").catch(() => null);
    if (d) this.reach(d);
  }

  /** The daemon is gone: the desktop shell starts it again, as at launch (ensure_daemon: it answers
   * at once if a daemon is up, else starts one and waits for it). */
  private async revive(): Promise<void> {
    if (!inTauri) return;
    const { invoke } = await import("@tauri-apps/api/core");
    const d = await invoke<Daemon>("ensure_daemon").catch(() => null);
    if (d) this.reach(d);
  }

  /** A GET URL that carries the token itself: for EventSource, <img> and links opened elsewhere. */
  private url(path: string) {
    if (!this.token) return this.base + path;
    return `${this.base}${path}${path.includes("?") ? "&" : "?"}token=${encodeURIComponent(this.token)}`;
  }

  /** Where a computer's API is reached: this one's own, or a paired one's through the proxy. */
  private root(host: number | null) {
    return host === null ? "/api" : `/api/r/${host}`;
  }

  /** A group's path, on the computer it lives on. */
  private g(key: number, rest = "") {
    const { host, id } = groupRef(key);
    return `${this.root(host)}/groups/${id}${rest}`;
  }

  /** A call about a group: sent to its computer, the reply keyed as the app keys groups. */
  private async gcall<T>(method: string, key: number, rest: string, body?: unknown, raw?: Blob): Promise<T> {
    const { host } = groupRef(key);
    const v = await this.call<T>(method, this.g(key, rest), body, raw);
    return host === null ? v : relabel(v, host);
  }

  /** This computer's groups, or a paired computer's (keyed for the app). */
  groups = async (host: number | null = null, unreadLimit = 0) => {
    const query = `?threads=true${unreadLimit ? `&unread_limit=${unreadLimit}` : ""}`;
    const list = await this.call<Group[]>("GET", `${this.root(host)}/groups${query}`);
    return host === null ? list : list.map((g) => remoteGroup(g, host));
  };
  /** Its version, and whether it is handing over to a newer daemon (after an update). */
  health = () =>
    this.call<{ ok: boolean; version: string; draining?: boolean; waits_for?: string[] }>("GET", "/api/health");
  /** An update that waits for turns at work: they stop at the next safe point and go on after it. */
  switchNow = () => this.call<{ ok: boolean }>("POST", "/api/handover/now");
  paused = () => this.call<Paused>("GET", "/api/pause");
  /** Ends the pause of a project (its main group) or of everything (null). */
  goOn = (project: number | null) =>
    this.call<Paused>("DELETE", `/api/pause${project === null ? "" : `?project=${project}`}`);
  /** Which engines a computer can run (this one, or a paired one for its groups). */
  /** `refresh`: the daemon probes every engine first (a failure is otherwise kept for a while). */
  engines = (host: number | null = null, refresh = false) =>
    this.call<EngineStatus[]>("GET", `${this.root(host)}/engines${refresh ? "?refresh=1" : ""}`);
  /** How an engine is started, and the command that makes (#673). */
  launch = (engine: Engine) => this.call<EngineLaunch>("GET", `/api/engines/${engine}/launch`);
  /** Saves it after a check run of the program (`--version`). */
  saveLaunch = (engine: Engine, config: LaunchConfig) =>
    this.call<EngineLaunch>("PUT", `/api/engines/${engine}/launch`, config);
  /** The command an unsaved config would make (nothing checked, nothing saved). */
  previewLaunch = (engine: Engine, config: LaunchConfig) =>
    this.call<{ preview: LaunchPreview }>("POST", `/api/engines/${engine}/launch/preview`, config);
  /** Decisions still waiting on the boss, oldest first. */
  asks = (id: number) => this.gcall<Message[]>("GET", id, "/asks");
  changes = (id: number, fresh = false) =>
    this.gcall<{
      roots: ChangeRoot[];
      stale?: boolean;
      roots_hidden?: number;
      partial?: boolean;
    }>("GET", id, `/changes${fresh ? "?fresh=true" : ""}`);
  diff = (id: number, root: string, what: string, file?: string) =>
    this.gcall<DiffText>("GET", id, `/diff?${new URLSearchParams({ root, what, ...(file ? { file } : {}) })}`);
  graph = (id: number, opts: { root?: string; limit?: number; before?: string } = {}) => {
    const q = new URLSearchParams();
    if (opts.root) q.set("root", opts.root);
    if (opts.limit) q.set("limit", String(opts.limit));
    if (opts.before) q.set("before", opts.before);
    const qs = q.toString();
    return this.gcall<Graph>("GET", id, `/graph${qs ? `?${qs}` : ""}`);
  };
  /** Where an attachment's bytes are served (image previews, opening it in a browser). */
  attachmentUrl = (id: number, path: string) => this.url(this.g(id, `/attachments?${new URLSearchParams({ path })}`));
  /** An attachment by its stored name (`attachment:<name>` in a message). */
  attachmentNamed = (id: number, name: string) => this.url(this.g(id, `/attachments?${new URLSearchParams({ name })}`));
  /** Where a file of the group's folder is served as it is (a paired computer's file reaches this
   *  one only through the local daemon; see openDownload). */
  fileUrl = (id: number, path: string) => this.url(this.g(id, `/file?${new URLSearchParams({ path, raw: "1" })}`));
  /** The latest proof of each card that has one (an older daemon has no such list: it fails). */
  facts = (id: number) => this.gcall<Proof[]>("GET", id, "/facts");
  tree = (id: number, path = "") => this.gcall<TreeEntry[]>("GET", id, `/tree?${new URLSearchParams({ path })}`);
  file = (id: number, path: string) => this.gcall<FilePreview>("GET", id, `/file?${new URLSearchParams({ path })}`);
  /** The members of main and of every open thread of a project (each with its `group_id`). */
  office = (project: number) => this.gcall<Member[]>("GET", project, "/office");
  cards = (id: number) => this.gcall<Card[]>("GET", id, "/cards?light=true");
  members = (id: number) => this.gcall<Member[]>("GET", id, "/members");
  conversation = async (id: number, combined: boolean) => {
    type Detail = { group: Group; members: Member[]; cards: Card[]; messages?: Message[]; asks?: Message[] };
    const parseDetail = async () => {
      const result = await this.gcall<Detail>(
        "GET",
        id,
        combined ? "?conversation=true&asides=true&light=true" : "?light=true",
      );
      const { host } = groupRef(id);
      return host === null ? result : { ...result, group: remoteGroup(result.group, host) };
    };
    const detail = parseDetail();
    if (combined) {
      const result = await detail;
      if (result.messages && result.asks) return { ...result, messages: result.messages, asks: result.asks };
      // A paired daemon may have changed version since its groups were listed.
    }
    const [result, messages, asks] = await Promise.all([detail, this.messages(id), this.asks(id)]);
    return { ...result, messages, asks };
  };
  createGroup = (name: string, cwd: string, lead: MemberConfig) =>
    this.call<Group>("POST", "/api/groups", { name, cwd, lead });
  /** Begins a thread of a project with the boss's first words there; `from`: split off another chat of it. */
  beginThread = async (project: number, text: string, attachments: string[], from?: Group["origin"]) => {
    const { host } = groupRef(project);
    const begun = await this.gcall<{ group: Group; message: Message }>("POST", project, "/threads", {
      text,
      attachments,
      ...(from && { from: { thread: groupRef(from.thread).id, message: from.message } }),
    });
    return host === null ? begun : { ...begun, group: remoteGroup(begun.group, host) };
  };
  /** Closes a thread or opens it again. With something unfinished in it closing is refused
   *  (`thread_unfinished`, with what) unless `force`. */
  closeThread = async (id: number, closed: boolean, force = false) => {
    const { host } = groupRef(id);
    const group = await this.gcall<Group>("POST", id, "/closed", { closed, force });
    return host === null ? group : remoteGroup(group, host);
  };
  /** Switches a project to threads that are tasks, or back: nothing is lost either way. */
  /** A thread's goal, its owner (a member's name; they are told), or the threads it waits on (all of
   *  them, ids as the daemon has them). */
  updateWork = async (thread: number, patch: { goal?: string; owner?: string; after?: number[] }) => {
    const { host } = groupRef(thread);
    const work = await this.gcall<ThreadWork>("PATCH", thread, "/work", patch);
    return host === null ? work : remoteWork(work, host);
  };
  /** Moves a message of the boss's to another thread of the project (`to`), or into a new one it begins.
   *  There its owner is woken; here the message stays with `meta.moved_to`. */
  moveMessage = async (id: number, message: number, to: { thread: number } | { title?: string }) => {
    const { host } = groupRef(id);
    const moved = await this.gcall<{ group: Group; message: Message }>("POST", id, `/messages/${message}/move`, to);
    return host === null ? moved : { ...moved, group: remoteGroup(moved.group, host) };
  };
  /** Takes such a move back (`id`, `message`: where it was first said): the thread is told to leave it, and
   *  one that began with it and has nothing else is closed. */
  undoMove = (id: number, message: number) => this.gcall<Message>("DELETE", id, `/messages/${message}/move`);
  /** The message is for the front desk itself (`meta.where`): it is woken with it again. */
  stayHere = (id: number, message: number) => this.gcall<Message>("DELETE", id, `/messages/${message}/where`);
  updateGroup = async (id: number, patch: Partial<Pick<Group, "title" | "name" | "cwd" | "im_channel">>) => {
    const { host } = groupRef(id);
    const group = await this.gcall<Group>("PATCH", id, "", patch);
    return host === null ? group : remoteGroup(group, host);
  };

  /** IM channels: their state, logging in and out, the language they speak in. */
  im = () => this.call<ImStatus[]>("GET", "/api/im");
  /** The engines' allowances; `refresh` asks the engines now (up to ~30 s). */
  /** The engines' usage scripts, as the settings file names them. */
  usageSettings = () => this.call<UsageSettings>("GET", "/api/usage");
  /** Token usage across all projects on this computer, grouped by local time, engine, model and thread. */
  tokenStats = (range: StatsRange, signal?: AbortSignal) =>
    this.call<TokenStats>("GET", `/api/stats/tokens?range=${encodeURIComponent(range)}`, undefined, undefined, signal);
  /** Runs the engine's script now. */
  checkUsage = (engine: Engine) => this.call<QuotaSnapshot>("POST", `/api/usage/${engine}/check`);
  quota = (refresh = false) => this.call<QuotaSnapshot[]>("GET", `/api/quota${refresh ? "?refresh=1" : ""}`);
  imLogin = (id: string) => this.call("POST", `/api/im/${id}/login`);
  imCode = (id: string, code: string) => this.call("POST", `/api/im/${id}/code`, { code });
  imCancel = (id: string) => this.call("POST", `/api/im/${id}/cancel`);
  imLogout = (id: string) => this.call("POST", `/api/im/${id}/logout`);
  imLang = (id: string, lang: string) => this.call("PATCH", `/api/im/${id}`, { lang });
  deleteGroup = (id: number) => this.gcall("DELETE", id, "");

  /** A page of the group's messages: the newest ones between `after` and `before`; with `card`, only
   *  those that may name that card (an older daemon ignores it: the caller checks each message). */
  /** `q`: a search, the chat messages whose text or sender has these words (a daemon before 0.1.49
   *  ignores it and gives the newest messages: the caller checks the words itself). `sender`: exact
   *  sender name filter (a daemon before #836 ignores it: the caller filters as well). */
  messages = (
    id: number,
    opts: { after?: number; before?: number; limit?: number; card?: number; q?: string; sender?: string } = {},
  ) => {
    const q = new URLSearchParams();
    if (opts.q) q.set("q", opts.q);
    if (opts.sender) q.set("sender", opts.sender);
    if (opts.card) q.set("card", String(opts.card));
    if (opts.after) q.set("after", String(opts.after));
    if (opts.before) q.set("before", String(opts.before));
    // the words said while working between them, over the limit (a search is for messages only)
    if (!opts.q && !opts.card) q.set("asides", "true");
    q.set("limit", String(opts.limit ?? 200));
    return this.gcall<Message[]>("GET", id, `/messages?${q}`);
  };
  /** `choice`: the boss picks that option of the decision in `reply_to` (text may be empty). */
  post = (
    id: number,
    text: string,
    extra: { reply_to?: number | null; attachments?: string[]; choice?: string } = {},
  ) => this.gcall<Message>("POST", id, "/messages", { text, ...extra });
  async upload(id: number, file: File, progress: (percent: number) => void, signal: AbortSignal) {
    const path = this.g(id, `/attachments?name=${encodeURIComponent(file.name || "pasted.png")}`);
    const send = () =>
      new Promise<XMLHttpRequest>((resolve, reject) => {
        signal.throwIfAborted();
        const xhr = new XMLHttpRequest();
        const abort = () => xhr.abort();
        xhr.open("POST", this.base + path);
        if (this.token) xhr.setRequestHeader("authorization", `Bearer ${this.token}`);
        xhr.setRequestHeader("content-type", "application/octet-stream");
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable && e.total) progress(Math.floor((100 * e.loaded) / e.total));
        };
        xhr.onload = () => resolve(xhr);
        xhr.onerror = () => reject(new ApiError("upload_connection", {}, "The upload connection was interrupted."));
        xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
        xhr.onloadend = () => signal.removeEventListener("abort", abort);
        signal.addEventListener("abort", abort);
        xhr.send(file);
      });
    let res = await send();
    if (res.status === 401 && (await this.renewToken())) {
      progress(0);
      res = await send();
    }
    if (res.status < 200 || res.status >= 300) throw ApiError.from(res.responseText || `HTTP ${res.status}`);
    return JSON.parse(res.responseText) as { path: string; size: number };
  }

  recruit = (id: number, name: string, cfg: MemberConfig) =>
    this.gcall<Member>("POST", id, "/members", { name, by: "boss", ...cfg });
  configure = (id: number, name: string, cfg: MemberConfig) =>
    this.gcall<Member>("PATCH", id, `/members/${encodeURIComponent(name)}`, cfg);
  /** Free names, and what speaks against `like` (`except`: the member being renamed). */
  names = (id: number, like = "", except = "") =>
    this.gcall<{ suggested: string[]; alike: string | null; model: boolean }>(
      "GET",
      id,
      `/names?${new URLSearchParams({ like, ...(except ? { except } : {}) })}`,
    );
  memberAction = (id: number, name: string, action: "stop" | "retry" | "reset") =>
    this.gcall<Member>("POST", id, `/members/${encodeURIComponent(name)}/${action}`);
  dismiss = (id: number, name: string) => this.gcall("DELETE", id, `/members/${encodeURIComponent(name)}?by=boss`);

  createCard = (
    id: number,
    card: { title: string; body?: string; assignee?: string; parent?: number; after?: number[] },
  ) => this.gcall<Card>("POST", id, "/cards", card);

  /** One card, whole. */
  card = (id: number, cardId: number) => this.gcall<Card>("GET", id, `/cards/${cardId}`);
  updateCard = (
    id: number,
    cardId: number,
    patch: { title?: string; body?: string; status?: CardStatus; flags?: CardFlag[]; assignee?: string },
  ) => this.gcall<Card>("PATCH", id, `/cards/${cardId}`, patch);

  /** One run (a message's `run_id`). */
  run = (groupId: number, runId: number) => this.call<Run>("GET", `${this.root(groupRef(groupId).host)}/runs/${runId}`);
  /** A member's runs, newest first: the latest `RUNS_PAGE`, or those before run `before`. */
  runs = (id: number, member?: string, before?: number, limit = RUNS_PAGE) =>
    this.gcall<Run[]>(
      "GET",
      id,
      `/runs?limit=${limit}${member ? `&member=${encodeURIComponent(member)}` : ""}${before ? `&before=${before}` : ""}`,
    );
  /** The lines of a run's log that end where `before` starts (a byte offset): "earlier output". */
  runLogBefore = (groupId: number, runId: number, before: number, lines = 400) =>
    this.call<{ text: string; before: number; end: number }>(
      "GET",
      `${this.root(groupRef(groupId).host)}/runs/${runId}/log?page=1&lines=${lines}&before=${before}`,
    );
  /** The last `lines` lines of a run's log (runs are numbered per computer: the group says which). */
  runLog = (groupId: number, runId: number, lines = 400) =>
    this.call<string>("GET", `${this.root(groupRef(groupId).host)}/runs/${runId}/log?lines=${lines}`);
  /** Raw appended bytes decoded as UTF-8, or a bounded text tail from an older daemon. */
  runLogTail = (groupId: number, runId: number, after: number, lines = 400) =>
    this.call<{ text: string; before: number; end: number } | string>(
      "GET",
      `${this.root(groupRef(groupId).host)}/runs/${runId}/log?lines=${lines}&after=${after}`,
    );
  models = (engine: Engine, refresh = false, host: number | null = null) =>
    this.call<ModelInfo[]>("GET", `${this.root(host)}/engines/${engine}/models${refresh ? "?refresh=true" : ""}`);

  /** The group's library: its documents, search, one read, its bytes, writing (`put` either way, `add`
   *  only a new name), removing, earlier versions and restoring one. The boss writes as `boss`. */
  library = (id: number) => this.gcall<LibraryDoc[]>("GET", id, "/library");
  librarySearch = (id: number, q: string) =>
    this.gcall<LibrarySearchHit[]>("GET", id, `/library/search?${new URLSearchParams({ q })}`);
  libraryDoc = (id: number, name: string) =>
    this.gcall<LibraryRead>("GET", id, `/library/doc?${new URLSearchParams({ name })}`);
  libraryRawUrl = (id: number, name: string) =>
    this.url(this.g(id, `/library/doc?${new URLSearchParams({ name, raw: "1" })}`));
  libraryWrite = (id: number, name: string, body: Blob | null, opts: { mode: "put" | "add"; summary?: string }) => {
    if (body && body.size > 64 * 1024 * 1024) {
      return Promise.reject(new ApiError("library_too_large", {}, "Library files can be up to 64 MiB."));
    }
    const q = new URLSearchParams({ name, mode: opts.mode });
    if (opts.summary !== undefined) q.set("summary", opts.summary);
    // no body: only the summary changes
    if (!body) q.set("keep", "1");
    return this.gcall<LibraryDoc>("POST", id, `/library/doc?${q}`, undefined, body ?? new Blob([]));
  };
  libraryRemove = (id: number, name: string) =>
    this.gcall<LibraryDoc>("DELETE", id, `/library/doc?${new URLSearchParams({ name })}`);
  /** Moves, renames or removes documents all at once (all or nothing); posting `undo` back reverses it. */
  libraryBatch = (id: number, batch: { ops: LibraryOp[] } | LibraryUndo) =>
    this.gcall<{ undo: LibraryUndo }>("POST", id, "/library/batch", batch);
  libraryVersions = (id: number, name: string) =>
    this.gcall<LibraryVersion[]>("GET", id, `/library/versions?${new URLSearchParams({ name })}`);
  libraryRestore = (id: number, name: string, version: string) =>
    this.gcall<LibraryDoc>("POST", id, `/library/restore?${new URLSearchParams({ name, version })}`);

  /** Remote control, this computer as host: the switch, a join code, requests, paired devices. */
  remoteHost = () => this.call<RemoteHostStatus>("GET", "/api/remote/host");
  setRemoteHost = (enabled: boolean) => this.call<RemoteHostStatus>("PATCH", "/api/remote/host", { enabled });
  remoteInvite = () => this.call<{ code: string; expires_at: string }>("POST", "/api/remote/host/invite");
  remoteDecide = (id: number, allow: boolean) =>
    this.call("POST", `/api/remote/host/requests/${id}/${allow ? "allow" : "deny"}`);
  remoteRevoke = (id: number) => this.call("DELETE", `/api/remote/host/devices/${id}`);
  /** Remote control, this computer as guest: the computers it uses, nearby ones, pairing, forgetting. */
  remoteHosts = () => this.call<RemoteHost[]>("GET", "/api/remote/hosts");
  remoteNearby = () => this.call<{ name: string; address: string }[]>("GET", "/api/remote/nearby");
  remoteAdd = (code: string, address?: string) =>
    this.call<RemoteHost>("POST", "/api/remote/hosts", { code, ...(address ? { address } : {}) });
  remoteForget = (id: number) => this.call("DELETE", `/api/remote/hosts/${id}`);

  events(onEvent: (e: DaemonEvent) => void, onState: (connected: boolean) => void): () => void {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    // since when the connection is lost, and when the shell was last asked to start the daemon
    let lostAt: number | null = null;
    let lastTry: number | null = null;
    // the app reconnects by itself rather than leave it to EventSource: WebView2 reports a lost
    // stream once, then retries the same address quietly forever, so a daemon that came back on
    // another port (a handover's new daemon may have to) would never be found
    const reconnect = async () => {
      if (shouldRevive(lostAt, lastTry, Date.now())) {
        // still gone: a daemon that died is not coming back by itself
        lastTry = Date.now();
        await this.revive();
      } else {
        await this.locate();
      }
      if (!closed) open();
    };
    const open = () => {
      const source = new EventSource(this.url("/api/events?threads=true"));
      es = source;
      source.onopen = () => {
        lostAt = lastTry = null;
        onState(true);
      };
      source.onerror = () => {
        source.close();
        if (closed || es !== source) return;
        es = null;
        onState(false);
        lostAt ??= Date.now();
        retry = setTimeout(() => void reconnect(), RECONNECT_MS);
      };
      source.onmessage = (m) => {
        if (!m.data) return;
        try {
          onEvent(JSON.parse(m.data));
        } catch {
          /* ignore malformed SSE frame */
        }
      };
    };
    open();
    return () => {
      closed = true;
      clearTimeout(retry);
      es?.close();
    };
  }
}
