// A project's threads. A thread is a group of its own (chat, members' sessions, tasks) hanging under the
// project's first group, which is its `main` thread; only the folder, the library and the settings are shared.
import type { Group } from "./api";

/** The project a group belongs to: itself, or for a thread its main group. */
export const projectOf = (g: Group) => g.project ?? g.id;

const find = (groups: Group[], id: number) => groups.find((x) => x.id === id);

/** Whether threads are switched on in the group's project. */
export const threadsOn = (groups: Group[], id: number) => {
  const g = find(groups, id);
  return !!g && !!find(groups, projectOf(g))?.threads;
};

/** A project's threads beside main (none while they are switched off: they are kept, out of sight). */
export const threadsOf = (groups: Group[], project: number) =>
  threadsOn(groups, project) ? groups.filter((g) => g.project === project) : [];

/** Whether the group's project has threads beside main, so that a thread has to be named. */
export const several = (groups: Group[], id: number) => {
  const g = find(groups, id);
  return !!g && threadsOf(groups, projectOf(g)).length > 0;
};

/** A thread's title; a project's own chat is its thread `main`. */
export const threadTitle = (g: Group) => (g.project === undefined ? "main" : (g.title ?? g.name));

/** Where a thread stands: main; waiting for the boss; someone at work or waiting for something; at rest; closed. */
export const PARTS = ["main", "needs", "busy", "still", "done"] as const;
export type Part = (typeof PARTS)[number];
export interface Placed {
  id: number;
  part: Part;
  /** One step in, right under the thread it was split off. */
  inset: boolean;
}

function partOf(g: Group): Part {
  if (g.project === undefined) return "main";
  if (g.closed_at) return "done";
  if (g.waiting) return "needs";
  return g.at_work?.length || g.waited_for?.length ? "busy" : "still";
}

/** The threads in the list's order: by part, in each the latest message first. One split off another stands
 *  right under it when both are in the same part (main is above them all: those split off it are not set in). */
export function arrange(threads: Group[]): Placed[] {
  const at = (g: Group) => Date.parse(g.closed_at ?? g.last_at ?? g.created_at) || 0;
  const out: Placed[] = [];
  for (const part of PARTS) {
    const here = threads.filter((g) => partOf(g) === part).sort((a, b) => at(b) - at(a) || b.id - a.id);
    const origin = (g: Group) => here.find((o) => o.id !== g.id && o.id === g.origin?.thread);
    const add = (g: Group, inset: boolean) => {
      out.push({ id: g.id, part, inset });
      for (const o of here) if (origin(o) === g) add(o, true);
    };
    for (const g of here) if (!origin(g)) add(g, false);
  }
  return out;
}
