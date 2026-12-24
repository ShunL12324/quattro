// A project's threads. A thread is a group of its own (chat, members' sessions, tasks) hanging under the
// project's first group, which is its `main` thread; only the folder, the library and the settings are shared.
import type { Group } from "./api";

/** The project a group belongs to: itself, or for a thread its main group. */
export const projectOf = (g: Group) => g.project ?? g.id;

/** Whether threads are switched on in the group's project. */
export const threadsOn = (groups: Group[], id: number) => {
  const g = groups.find((x) => x.id === id);
  return !!g && !!(g.project === undefined ? g : groups.find((x) => x.id === g.project))?.threads;
};
