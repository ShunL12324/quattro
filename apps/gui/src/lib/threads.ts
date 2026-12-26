// A project's threads. A thread is a group of its own (chat, members' sessions, tasks) hanging under the
// project's first group, which is its `main` thread; only the folder, the library and the settings are shared.
import i18n from "../i18n";
import { draftKey, type Group, type ThreadState } from "./api";
import { initialPrefs } from "./prefs";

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

/** How a thread stands in the new look, by one rule for the list and the side panel: it failed when its owner's last
 *  turn did, or a helper's with a step there while nobody is at work, and is stopped only when somebody stopped the
 *  owner. `quiet`: nobody goes on, or the boss has not read the last word to them yet, so it waits for the boss. */
export type Standing = ThreadState | "failed" | "quiet";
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
  return state === "stopped" || (state === "idle" && unread) ? "quiet" : state;
}

/** The message a thread waits for the boss with in the new look, where no decision is open. */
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

/** A thread's title; a project's own chat is its thread `main`, or its Headquarters where threads are tasks and in
 *  the new look, where a title cut from the first message also loses its code marks. */
export const threadTitle = (g: Group) => {
  const { newLook } = initialPrefs();
  if (g.project !== undefined) {
    const title = g.title ?? g.name;
    return (newLook && title.replace(/`/g, "").trim()) || title;
  }
  return g.thread_tasks || newLook ? i18n.t("app:threads.frontDesk") : "main";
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

/** Where a thread stands: main; waiting for the boss (or stopped, for the boss to look at); someone at work or waiting for something; at rest; closed. */
export const PARTS = ["main", "needs", "busy", "still", "done"] as const;
/** The new look's parts: main is not among the threads (only a new one not begun stands there), one that failed or
 *  was stopped is apart from the questions, and one that waits for something from those at work and at rest. */
export const NEW_PARTS = ["main", "needs", "failed", "stopped", "busy", "waits", "still", "done"] as const;
export type Part = (typeof NEW_PARTS)[number];
export interface Placed {
  id: number;
  part: Part;
  /** One step in, right under the thread it was split off. */
  inset: boolean;
}

function partOf(g: Group): Part {
  // (a new one stands right under main until its first words are said)
  if (g.project === undefined || g.draft) return "main";
  if (g.closed_at) return "done";
  if (g.waiting) return "needs";
  if (g.work) {
    const state = stateOf(g);
    return state === "stopped" ? "needs" : state === "working" || state === "waits" ? "busy" : "still";
  }
  return g.at_work?.length || g.waited_for?.length ? "busy" : "still";
}

function newPartOf(g: Group, seen: Seen): Part {
  if (!g.work || g.draft) return partOf(g);
  const standing = standingOf(g, seen);
  if (standing === "failed" || standing === "stopped") return standing;
  if (standing === "quiet") return "needs";
  return standing === "waits" ? standing : partOf(g);
}

/** The threads in the list's order: by part, in each the latest message first. One split off another stands
 *  right under it when both are in the same part (main is above them all: those split off it are not set in). */
export function arrange(threads: Group[], newLook = false, seen: Seen = {}): Placed[] {
  const parts = newLook ? NEW_PARTS : PARTS;
  const placeOf = newLook ? newPartOf : partOf;
  const at = (g: Group) => Date.parse(g.closed_at ?? g.last_at ?? g.created_at) || 0;
  const out: Placed[] = [];
  for (const part of parts) {
    const here = threads
      .filter((g) => placeOf(g, seen) === part)
      .sort((a, b) => Number(!!a.draft) - Number(!!b.draft) || at(b) - at(a) || b.id - a.id);
    const origin = (g: Group) =>
      here.find((o) => o.project !== undefined && o.id !== g.id && o.id === g.origin?.thread);
    const add = (g: Group, inset: boolean) => {
      out.push({ id: g.id, part, inset });
      for (const o of here) if (origin(o) === g) add(o, true);
    };
    for (const g of here) if (!origin(g)) add(g, false);
  }
  return out;
}
