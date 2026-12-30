// How the views of the side panel divide its height: saved manual splits when the user dragged a divider,
// or adaptive shares driven by the thread map's natural content height so long maps get space and short maps
// expose more of the project pane below.
import { type RefObject, useEffect, useLayoutEffect } from "react";

import { PANEL_VIEWS, type PanelView } from "../../lib/store";

const KEY = "quattro.panelShares";
export type Shares = Record<PanelView, number>;
export const DEFAULT: Shares = { members: 57, tasks: 21, project: 22 };
/** The least height of each view; scaled proportionally on very short frames so neither pane crushes. */
export const LEAST: Record<PanelView, number> = { members: 180, tasks: 76, project: 76 };

export interface AdaptiveInput {
  avail: number;
  visible: Record<PanelView, boolean>;
  mapContentHeight: number | null;
  headerHeight: number;
  detailHeight: number;
  rosterHeight: number;
  emptyThread: boolean;
  tasksNatural: number;
  tasksExpanded: boolean;
  projectEmpty: boolean;
}

function parseSaved(): Shares | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const kept = JSON.parse(raw) as Partial<Shares> | null;
    if (!kept || typeof kept !== "object") return null;
    return PANEL_VIEWS.every((v) => Number.isFinite(kept[v]) && Number(kept[v]) > 0) ? (kept as Shares) : null;
  } catch {
    return null;
  }
}

function hasSaved(): boolean {
  return parseSaved() !== null;
}

export function saved(): Shares {
  return parseSaved() ?? DEFAULT;
}

/** Effective shares currently applied on the panel so dragging a divider starts smoothly from adaptive sizes. */
export function currentShares(panel?: ParentNode | null): Shares {
  const manual = parseSaved();
  if (manual || !panel) return manual ?? DEFAULT;
  const out: Shares = { ...DEFAULT };
  let found = 0;
  for (const v of PANEL_VIEWS) {
    const view = panel.querySelector<HTMLElement>(`:scope > .panel-view[data-view="${v}"]`);
    if (!view || view.style.display === "none") continue;
    const grow = Number(view.style.flexGrow);
    if (Number.isFinite(grow) && grow > 0) {
      out[v] = grow;
      found += 1;
    }
  }
  return found >= 2 ? out : DEFAULT;
}

/** Sizes the panel's views directly on each `.panel-view` instead of mutating inherited custom
 *  properties on `:root`, so dragging a panel divider never restyles the rest of the app. */
export function apply(shares: Shares, panel?: ParentNode | null) {
  const root = panel ?? document.querySelector(".panel");
  if (!root) return;
  for (const v of PANEL_VIEWS) {
    const view = root.querySelector<HTMLElement>(`:scope > .panel-view[data-view="${v}"]`);
    if (!view) continue;
    // (folded to a line it has no share; the one it had is kept for when it unfolds)
    const next = view.dataset.folded === "true" ? "0" : String(shares[v]);
    if (view.style.flexGrow !== next) view.style.flexGrow = next;
  }
}

/** Pure adaptive height allocator for an unsized panel (no saved manual split). */
export function computeAdaptiveShares(input: AdaptiveInput): Shares {
  const { avail, visible, mapContentHeight, emptyThread, tasksNatural, tasksExpanded, projectEmpty } = input;
  if (avail <= 0) return DEFAULT;
  const on = PANEL_VIEWS.filter((v) => visible[v]);
  if (on.length <= 1) return DEFAULT;

  // Without a thread map (e.g. project overview), preserve the default split; when Members is hidden, let Tasks
  // stay compact so Project uses the space below.
  if (mapContentHeight === null || !visible.members) {
    if (visible.members || !visible.tasks || !visible.project || tasksNatural <= 0) return DEFAULT;
    const tasksCap = Math.round(avail * (tasksExpanded ? 0.45 : 0.24));
    // (a thread without tasks is one line: no more than that)
    const tasksPx = Math.max(Math.min(LEAST.tasks, tasksNatural, avail * 0.3), Math.min(tasksNatural, tasksCap));
    const projectPx = Math.max(1, avail - tasksPx);
    const pair = DEFAULT.tasks + DEFAULT.project;
    return {
      members: DEFAULT.members,
      tasks: Math.max(1, Math.round(((pair * tasksPx) / avail) * 10) / 10),
      project: Math.max(1, Math.round(((pair * projectPx) / avail) * 10) / 10),
    };
  }

  const membersNeed = Math.ceil(input.headerHeight + mapContentHeight + input.detailHeight + input.rosterHeight + 8);
  let tasksPx = 0;
  if (visible.tasks) {
    const tasksCap = Math.round(avail * (tasksExpanded ? 0.34 : 0.24));
    const desired = tasksNatural > 0 ? Math.min(tasksNatural, tasksCap) : Math.round(avail * 0.16);
    const maxTasks = Math.max(0, avail - LEAST.members - (visible.project ? LEAST.project : 0));
    const floor = Math.min(LEAST.tasks, Math.round(avail * 0.2));
    tasksPx = Math.max(floor, Math.min(desired, Math.max(floor, maxTasks)));
  }

  const rem = Math.max(1, avail - tasksPx);
  let membersPx = rem;
  let projectPx = 0;
  if (visible.project) {
    let projectMin = projectEmpty ? Math.min(100, Math.round(rem * 0.22)) : Math.min(196, Math.round(rem * 0.26));
    // a map can be panned, but a thread without a task holds the only New task button: it may take more of a low panel
    if (emptyThread) projectMin = Math.min(projectMin, LEAST.project);
    const membersFloor = Math.min(LEAST.members, Math.round(rem * 0.6));
    if (emptyThread && projectEmpty) {
      projectPx = Math.max(Math.min(LEAST.project, Math.round(rem * 0.22)), projectMin);
      membersPx = Math.max(1, rem - projectPx);
    } else {
      const maxMembers = Math.max(membersFloor, rem - projectMin);
      membersPx = Math.max(membersFloor, Math.min(membersNeed, maxMembers));
      projectPx = Math.max(1, rem - membersPx);
    }
  }

  // the views that are off keep their default share, in proportion to the others'
  const sum = on.reduce((n, v) => n + DEFAULT[v], 0);
  const share = (v: PanelView, px: number) =>
    visible[v] ? Math.max(1, Math.round((px / avail) * sum * 10) / 10) : DEFAULT[v];
  return {
    members: share("members", membersPx),
    tasks: share("tasks", tasksPx),
    project: share("project", projectPx),
  };
}

type MembersNeed = Pick<
  AdaptiveInput,
  "mapContentHeight" | "headerHeight" | "detailHeight" | "rosterHeight" | "emptyThread"
>;

/** What the thread's map needs, and what stands around it. */
function measureMembers(panel: HTMLElement, avail: number): MembersNeed {
  const view = panel.querySelector<HTMLElement>(':scope > .panel-view[data-view="members"]');
  const roster = view?.querySelector<HTMLElement>(".team-list");
  let rosterHeight = roster?.offsetHeight ?? 0;
  if (roster?.dataset.open === "true") {
    rosterHeight = Math.max(rosterHeight, Math.min(roster.scrollHeight, Math.round(Math.max(0, avail) * 0.34)));
  }

  const plan = view?.querySelector<HTMLElement>(".flat-plan[data-map-content-height]");
  if (!plan) return { mapContentHeight: null, headerHeight: 0, detailHeight: 0, rosterHeight, emptyThread: false };
  const map = Number(plan.dataset.mapContentHeight);
  let headerHeight = 0;
  for (const child of plan.children) {
    // the map, the empty view and the detail are counted by themselves; .fp-body is the box around them
    if (child.matches(".fp-body, [data-canvas-viewport], [data-flat-empty], [data-flat-detail]")) continue;
    headerHeight += (child as HTMLElement).offsetHeight;
  }
  // (New task stands under a map that has no task yet)
  const newTask = plan.querySelector<HTMLElement>(".fp-empty-action");
  headerHeight += newTask?.offsetHeight ?? 0;
  const detail = plan.querySelector<HTMLElement>("[data-flat-detail]")?.offsetHeight ?? 0;
  return {
    mapContentHeight: map > 0 ? map : null,
    headerHeight,
    detailHeight: detail > 0 ? detail + 8 : 0,
    rosterHeight,
    emptyThread:
      plan.matches("[data-flat-empty]") || plan.querySelector("[data-flat-empty]") !== null || newTask !== null,
  };
}

function measureTasks(panel: HTMLElement): Pick<AdaptiveInput, "tasksNatural" | "tasksExpanded"> & { head: number } {
  // the tasks of the last threads stay rendered beside the open one's: only that one has a height
  const views = panel.querySelectorAll<HTMLElement>(':scope > .panel-view[data-view="tasks"] .tasks-view');
  const view = [...views].find((v) => v.offsetHeight > 0);
  const head = view?.querySelector<HTMLElement>(":scope > .view-head")?.offsetHeight ?? 0;
  const body = view?.querySelector<HTMLElement>(".ptab-body")?.scrollHeight ?? 0;
  return {
    head,
    tasksNatural: head + body > 0 ? head + body + 8 : 0,
    tasksExpanded: !!view?.querySelector(".board-stage.open"),
  };
}

function measurePanel(panel: HTMLElement, visible: Record<PanelView, boolean>): AdaptiveInput {
  let avail = panel.clientHeight;
  for (const el of panel.querySelectorAll<HTMLElement>(":scope > :is(.view-switch, .panel-split)")) {
    avail -= el.offsetHeight;
  }
  const project = panel.querySelector<HTMLElement>(':scope > .panel-view[data-view="project"]');
  const { head, ...tasks } = measureTasks(panel);
  // folded, the tasks take their line off the height, and the others divide the rest
  const folded = panel.querySelector(':scope > .panel-view[data-folded="true"]') !== null;
  if (folded) avail -= head;
  return {
    avail,
    visible: folded ? { ...visible, tasks: false } : visible,
    ...measureMembers(panel, avail),
    ...tasks,
    projectEmpty: project?.dataset.projectEmpty === "true",
  };
}

function visibleViewsOf(panel: HTMLElement): Record<PanelView, boolean> {
  const out = { members: false, tasks: false, project: false };
  for (const v of PANEL_VIEWS) {
    const view = panel.querySelector<HTMLElement>(`:scope > .panel-view[data-view="${v}"]`);
    out[v] = !!view && view.style.display !== "none";
  }
  return out;
}

/** Applies saved manual shares if present, otherwise computes adaptive shares from the panel's live contents. */
export function syncShares(panel?: ParentNode | null, visible?: Record<PanelView, boolean>) {
  const root = (panel ?? document.querySelector(".panel")) as HTMLElement | null;
  if (!root) return;
  const manual = parseSaved();
  if (manual) {
    apply(manual, root);
    return;
  }
  const shown = visible ?? visibleViewsOf(root);
  apply(computeAdaptiveShares(measurePanel(root, shown)), root);
}

export function keep(shares: Shares, panel?: ParentNode | null) {
  if (shares === DEFAULT) {
    localStorage.removeItem(KEY);
    syncShares(panel);
  } else {
    localStorage.setItem(KEY, JSON.stringify(shares));
    apply(shares, panel);
  }
}

/** Keeps saved or adaptive heights in place across mounts, view toggles, thread switches and map height updates. */
export function usePanelShares(
  panel: RefObject<HTMLElement | null>,
  visible: Record<PanelView, boolean>,
  active: number,
  tasksFolded: boolean,
) {
  const { members, tasks, project } = visible;
  useLayoutEffect(() => {
    syncShares(panel.current, { members, tasks, project });
  }, [panel, members, tasks, project, active, tasksFolded]);

  useEffect(() => {
    const root = panel.current;
    if (!root) return;
    let raf = 0;
    const schedule = () => {
      if (hasSaved() || raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (!hasSaved()) syncShares(root, { members, tasks, project });
      });
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    const mutations = new MutationObserver(schedule);
    mutations.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "data-map-content-height",
        "data-flat-empty",
        "data-open",
        "data-project-empty",
        "aria-expanded",
      ],
    });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      resize.disconnect();
      mutations.disconnect();
    };
  }, [panel, members, tasks, project, active, tasksFolded]);
}
