import type { Engine } from "./daemon";

export type CardStatus = "todo" | "doing" | "done";
export type CardFlag = "blocked" | "needs";

export interface ConversationSnapshot {
  group: Group;
  members: Member[];
  cards: Card[];
  /** Older daemons return these only through the separate messages and asks endpoints. */
  messages?: Message[];
  asks?: Message[];
}

export interface ThreadMessage {
  group: Group;
  message: Message;
}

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
  /** A closed thread that goes on in another one: that thread's key (cleared if the target is deleted). */
  merged_into?: number | null;
  /** An open thread about to go on in another once nobody works in it (nothing shown for it). */
  merging_into?: number | null;
  /** Only in the list response (kept up to date by the store): the last
   *  thing said, also while working; when the last message came; who is at work, and who waits for something. */
  last_line?: { who: string; text: string } | null;
  last_at?: string | null;
  at_work?: string[];
  waited_for?: string[];
  /** Kept the same way: whose last turn failed, who waits for an automatic retry, and whom somebody stopped
   *  (absent from an older daemon). */
  failed?: string[];
  retrying?: GroupRetrying[];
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
  /** The result its owner stated, while no new work came after it: the work is finished, and the thread stays open
   *  until the boss closes it. Absent without one and from an older daemon. */
  reached?: { text: string; message: number; by: string; at: string } | null;
}

/** What a member's message says about the work. All but `note` wake whom they are for. */
type StepKind = "finished" | "question" | "answer" | "sent_back" | "problem" | "note";

export interface NameSuggestions {
  suggested: string[];
  alike: string | null;
  model: boolean;
}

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
  /** The planned automatic retry after a passing connection failure; null when none is planned. */
  retry?: MemberRetry | null;
  cursor: number;
  created_at: string;
  /** The tokens of all its finished turns (the running one's come with the live run); null when none
   *  reported any, absent from an older daemon. */
  tokens_total?: number | null;
  /** When it last worked in this thread; null when never, absent from an older daemon. */
  last_turn_at?: string | null;
}

export interface MemberRetry {
  n: number;
  of: number;
  at: string;
}

export interface GroupRetrying {
  name: string;
  at: string | null;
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
interface Ask {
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
  result?: { text: string; message: number; by: string; at: string; group_id?: number } | null;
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
    /** The chat that message stands in when it is not the task's own (it was moved since; `result` too);
     *  absent otherwise, and from an older daemon. */
    group_id?: number;
  } | null;
  /** The message of the boss's open question that belongs to this step; null when none is open. */
  asks?: number | null;
  /** Why it was dropped. Its status is `done`, but it is not finished work; null for any other card. */
  dropped?: string | null;
  /** When it was put away: closed, and left out of the map and its count. Absent otherwise, and from an older daemon. */
  archived?: string | null;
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
  /** Tokens used so far; null when the engine reported none. */
  tokens?: Tokens | null;
  /** How full the context is; `size` when known. */
  context?: { used: number; size: number | null } | null;
  /** The card it worked on, when that is clear (the member's one card in progress, or the one it
   *  started during the turn). */
  card_id?: number | null;
  /** Its latest steps (5 at most), newest last. */
  recent?: Action[];
}

export interface RunLogPage {
  text: string;
  before: number;
  end: number;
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
