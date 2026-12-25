// The boss's pause of a project (with its threads) or of everything on this computer. A paired computer's projects
// are paused there, not from here.
import type { Group, Paused } from "./api";
import { projectOf } from "./threads";

/** Whether the members of this group are paused. */
export const isPaused = (pause: Paused, groups: Group[], id: number | null) => {
  const g = groups.find((x) => x.id === id);
  return !!g && g.host === undefined && (!!pause.all || pause.projects.some((p) => p.project === projectOf(g)));
};

/** How many members go on or wake when it ends: of one project, or of all that are paused. */
export const waitingIn = (pause: Paused, project?: number) =>
  pause.waiting.reduce((n, w) => (project === undefined || w.project === project ? n + w.members : n), 0);
