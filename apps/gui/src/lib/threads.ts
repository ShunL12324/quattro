// A project's threads. A thread is a group of its own (chat, members' sessions, tasks) hanging under the
// project's first group, which is its `main` thread; only the folder, the library and the settings are shared.
import i18n from "../i18n";
import { draftKey, type Group, type ThreadState } from "./api";

/** The project a group belongs to: itself, or for a thread its main group. */
export const projectOf = (g: Group) => g.project ?? g.id;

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

/** How a thread stands for the boss, by one rule for the list and the side panel: it failed when its owner's last
 *  turn did, or a helper's with a step there while nobody is at work, and is stopped only when somebody stopped the
 *  owner. `quiet`: nobody goes on, or the boss has not read the last word to them yet, so it waits for the boss.
 *  `blocked`: a task there is stuck and nobody is at work on it. */
export type Standing = ThreadState | "failed" | "quiet" | "blocked";
/** The last message the boss has seen in each group (the store's `seen`). */
export type Seen = Record<number, number>;
export function standingOf(g: Group, seen: Seen): Standing {
  const state = stateOf(g);
  const owner = g.work?.owner ?? "";
  if (state === "done" || state === "asks") return state;
  const failed = failedOf(g);
  if (failed === owner || (failed && state !== "working")) return "failed";
  if (state === "working") return state;
  if (g.stopped?.includes(owner)) return "stopped";
  const unread = (g.work?.to_boss?.message ?? 0) > (seen[g.id] ?? 0);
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
  stopped: [],
});

/** Where a thread stands: a new one, not begun; waiting for the boss; failed; blocked; stopped; someone at work; waiting for
 *  something else; at rest; closed. */
export const PARTS = ["new", "needs", "failed", "blocked", "stopped", "busy", "waits", "still", "done"] as const;
export type Part = (typeof PARTS)[number];
export interface Placed {
  id: number;
  part: Part;
  /** One step in, right under the thread it was split off. */
  inset: boolean;
}

function partOf(g: Group, seen: Seen): Part {
  if (g.draft) return "new";
  if (g.closed_at) return "done";
  if (g.waiting) return "needs";
  // (a computer with an older version says only who is at work)
  if (!g.work) return g.at_work?.length || g.waited_for?.length ? "busy" : "still";
  const standing = standingOf(g, seen);
  if (standing === "quiet") return "needs";
  if (standing === "working") return "busy";
  return standing === "failed" || standing === "blocked" || standing === "stopped" || standing === "waits"
    ? standing
    : "still";
}

/** The threads in the list's order: by part, in each the latest message first. One split off another stands
 *  right under it when both are in the same part. */
export function arrange(threads: Group[], seen: Seen = {}): Placed[] {
  const at = (g: Group) => Date.parse(g.closed_at ?? g.last_at ?? g.created_at) || 0;
  const out: Placed[] = [];
  for (const part of PARTS) {
    const here = threads
      .filter((g) => partOf(g, seen) === part)
      .sort((a, b) => Number(!!a.draft) - Number(!!b.draft) || at(b) - at(a) || b.id - a.id);
    const origin = (g: Group) => here.find((o) => o.id !== g.id && o.id === g.origin?.thread);
    const add = (g: Group, inset: boolean) => {
      out.push({ id: g.id, part, inset });
      for (const o of here) if (origin(o) === g) add(o, true);
    };
    for (const g of here) if (!origin(g)) add(g, false);
  }
  return out;
}
