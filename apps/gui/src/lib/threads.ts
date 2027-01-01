// A project's threads. A thread is a group of its own (chat, members' sessions, tasks) hanging under the
// project's first group, which is its `main` thread; only the folder, the library and the settings are shared.
import i18n from "../i18n";
import { draftKey, type Group, type ThreadState } from "./api";

/** The project a group belongs to: itself, or for a thread its main group. */
export const projectOf = (g: Group) => g.project ?? g.id;

/** Who works right now in the whole project, or in one of its threads; everybody once, however many threads they are in. */
export const atWork = (groups: Group[], project: number, thread: number | null = null) => [
  ...new Set(
    groups
      .filter((g) => !g.closed_at && projectOf(g) === project && (thread === null || g.id === thread))
      .flatMap((g) => g.at_work ?? []),
  ),
];

/** The project of the group with this key (a group not in the list is its own). */
export const mainOf = (groups: Group[], id: number) => {
  const g = find(groups, id);
  return g ? projectOf(g) : id;
};

const find = (groups: Group[], id: number) => groups.find((x) => x.id === id);

/** Whether the group's project can have threads: not on a paired computer with an older version, or where they
 *  are switched off there. */
export const threadsOn = (groups: Group[], id: number) => {
  const g = find(groups, id);
  return !!g && !!find(groups, projectOf(g))?.threads;
};

/** A project's threads beside main. */
export const threadsOf = (groups: Group[], project: number) =>
  threadsOn(groups, project) ? groups.filter((g) => g.project === project) : [];

/** Whether in the group's project a thread is the task: with a goal, an owner and a state, its cards as steps. */
export const threadTasks = (groups: Group[], id: number) => {
  const g = find(groups, id);
  return !!g && !!find(groups, projectOf(g))?.thread_tasks;
};

/** How such a thread stands. A question or its end shows at once, before the daemon says so in `work`. */
export const stateOf = (g: Group): ThreadState =>
  g.closed_at ? "done" : g.waiting ? "asks" : g.work?.state === "asks" ? "idle" : (g.work?.state ?? "idle");

/** Whose failed turn holds a thread up: its owner's, or that of a member with an open step there. */
export const failedOf = (g: Group) =>
  [g.work?.owner ?? "", ...(g.work?.holders ?? [])].find((name) => g.failed?.includes(name));

/** A member waiting for an automatic retry in this thread: owner or open-step holder first, else earliest. */
export function retryingOf(g: Group): { name: string; at: string } | undefined {
  const list = (g.retrying ?? []).filter((r): r is { name: string; at: string } => !!r.at);
  if (!list.length) return undefined;
  const preferred = [g.work?.owner ?? "", ...(g.work?.holders ?? [])];
  for (const name of preferred) {
    const hit = name ? list.find((r) => r.name === name) : undefined;
    if (hit) return hit;
  }
  return list.reduce((best, r) => ((Date.parse(r.at) || 0) < (Date.parse(best.at) || 0) ? r : best));
}

/** How a thread stands for the boss, by one rule for the list and the side panel: it failed when its owner's last
 *  turn did, or a helper's with a step there while nobody is at work, and is stopped only when somebody stopped the
 *  owner. `quiet`: nobody goes on, or the boss has not read the last word to them yet, so it waits for the boss.
 *  `blocked`: a task there is stuck and nobody is at work on it. */
export type Standing = ThreadState | "failed" | "quiet" | "blocked";
/** The last message the boss has seen in each group (the store's `seen`). */
export type Seen = Record<number, number>;
const hasUnreadWord = (g: Group, seen: Seen) => (g.work?.to_boss?.message ?? 0) > (seen[g.id] ?? 0);
export function standingOf(g: Group, seen: Seen): Standing {
  const state = stateOf(g);
  const owner = g.work?.owner ?? "";
  if (state === "done" || state === "asks") return state;
  const unread = hasUnreadWord(g, seen);
  // with its result nothing more is to come, whatever became of its owner's last turn
  if (state === "idle" && g.work?.reached) return unread ? "quiet" : "idle";
  const failed = failedOf(g);
  if (failed === owner || (failed && state !== "working")) return "failed";
  if (state === "working") return state;
  if (g.stopped?.includes(owner)) return "stopped";
  if (state === "idle" && unread) return "quiet";
  if (g.work?.blocked && !(state === "stopped" && g.work.to_boss)) return "blocked";
  return state === "stopped" ? "quiet" : state;
}

/** The message a thread waits for the boss with, where no decision is open. */
export const toBossOf = (g: Group, seen: Seen) =>
  (g.work && !g.draft && standingOf(g, seen) === "quiet" && g.work.to_boss) || undefined;

/** Whether the group's project has threads beside main, so that a thread has to be named. */
export const several = (groups: Group[], id: number) => {
  const g = find(groups, id);
  return !!g && threadsOf(groups, projectOf(g)).length > 0;
};

/** Whether tasks can be added in a group: not in a thread that has not begun or is closed. */
export const takesWork = (groups: Group[], id: number) => {
  const g = find(groups, id);
  return !g?.draft && !g?.closed_at;
};

/** A thread's title, without the code marks of one cut from its first message; a project's own chat is its
 *  Headquarters. */
export const threadTitle = (g: Group) => {
  if (g.project === undefined) return i18n.t("app:threads.frontDesk");
  const title = g.title ?? g.name;
  return title.replace(/`/g, "").trim() || title;
};

/** The words alone, to tell whether two lines say the same. */
const wordsOf = (text: string) =>
  text
    .replace(/[`*.。\s]+/g, " ")
    .trim()
    .toLowerCase();

/** What is to come out of a thread, on one line: its outcome is one sentence, of a goal the first line says what it is
 *  about. "" where it only repeats the title, and for the main thread, which has none. */
export const goalLine = (g: Group) => {
  if (g.project === undefined || g.draft) return "";
  const text = g.work?.outcome?.trim() || g.work?.goal.trim() || "";
  const line = text.split("\n", 1)[0].replace(/^#+\s*/, "");
  return wordsOf(line) === wordsOf(threadTitle(g)) ? "" : line;
};

/** How a group is called where nothing else says which project it is in: `app`, or `app · its title`. */
export const chatName = (groups: Group[], g: Group) => {
  const main = find(groups, projectOf(g));
  return main && g.project !== undefined ? `${main.name} · ${threadTitle(g)}` : g.name;
};

/** A thread of the project that begins with the boss's first words there; nothing of it is kept before that. */
export const draftThread = (project: Group, title: string, origin: Group["origin"] = null, n = 0): Group => ({
  ...project,
  id: draftKey(project.id, n),
  origin,
  project: project.id,
  threads: false,
  title,
  draft: true,
  last_message_id: 0,
  last_mention_id: 0,
  unread_ids: [],
  waiting: 0,
  last_line: null,
  last_at: null,
  at_work: [],
  waited_for: [],
  failed: [],
  retrying: [],
  stopped: [],
});

/** The parts of the list, from the top: what waits for the boss, the other open threads, the closed ones. */
export const PARTS = ["needs", "open", "closed"] as const;
type Part = (typeof PARTS)[number];
export interface Placed {
  id: number;
  part: Part;
}

/** Whether nothing goes on in a thread before the boss does something: it asks, its last word to them is not
 *  read, or it failed and nobody is at work. One that is stuck, stopped or waits for another thread is not theirs. */
function needsBoss(g: Group, seen: Seen) {
  if (g.draft) return false;
  const standing = standingOf(g, seen);
  return standing === "asks" || !!toBossOf(g, seen) || (standing === "failed" && stateOf(g) !== "working");
}

/** The latest message (or the latest closed) first, a new thread not begun before all. */
export function latestFirst(threads: Group[]) {
  const at = (g: Group) => Date.parse(g.closed_at ?? g.last_at ?? g.created_at) || 0;
  return [...threads].sort((a, b) => Number(!!b.draft) - Number(!!a.draft) || at(b) - at(a) || b.id - a.id);
}

/** The threads in the list's order. `reading`: the open thread, when it stood in "needs" as the boss opened it.
 *  Its last word counts as unread until they go to another thread, so it does not move away as they read. */
export function arrange(threads: Group[], seen: Seen, reading?: number): Placed[] {
  const partOf = (g: Group): Part =>
    g.closed_at ? "closed" : needsBoss(g, g.id === reading ? {} : seen) ? "needs" : "open";
  const placed = latestFirst(threads).map((g) => ({ id: g.id, part: partOf(g) }));
  return PARTS.flatMap((part) => placed.filter((r) => r.part === part));
}

/** Whether two orders hold the same threads, the same ones of them closed. */
export const sameThreads = (a: Placed[], b: Placed[]) =>
  a.length === b.length &&
  a.every((x) => b.some((y) => y.id === x.id && (y.part === "closed") === (x.part === "closed")));
