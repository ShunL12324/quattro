import {
  PANEL_TAB_SPECS,
  type PanelPlace,
  type PanelTab,
  SETTINGS_SECTIONS,
  type SettingsSection,
} from "../model/navigation";
import { refreshChanges } from "./changes";
import { findCard } from "./selectors";
import {
  PANEL_KEY,
  PANEL_VIEWS,
  type PanelView,
  set,
  type State,
  state,
  TASK_VIEWS_KEY,
  type TaskView,
  type ViewerImage,
} from "./state";

type Views = Record<PanelView, boolean>;
const only = (view: PanelView): Views => ({ tasks: false, members: false, project: false, [view]: true });
const several = (views: Views) => PANEL_VIEWS.filter((v) => views[v]).length > 1;

/** What the side panel shows, kept for the next start. */
function setPanel(panelViews: Views, panelTab = state.panelTab) {
  localStorage.setItem(PANEL_KEY, JSON.stringify({ ...panelViews, tab: panelTab }));
  set({ panelViews, panelTab });
}

function readFor(tab: PanelTab) {
  if (PANEL_TAB_SPECS[tab].refreshesChanges && state.active !== null) void refreshChanges(state.active);
}

/** A tab of the side panel was chosen: it has the panel to itself. */
export function choosePlace(place: PanelPlace) {
  if (place === "tasks" || place === "members") return setPanel(only(place));
  readFor(place);
  setPanel(only("project"), place);
}

/** A link leads to one of the project's tabs. Views that are shown together stay. */
export function showTab(panelTab: PanelTab) {
  readFor(panelTab);
  setPanel(several(state.panelViews) ? { ...state.panelViews, project: true } : only("project"), panelTab);
  set({ panelOpen: true, schedulesOpen: false });
}

/** A link leads to the tasks or the members. */
export function showView(view: "tasks" | "members") {
  setPanel(several(state.panelViews) ? { ...state.panelViews, [view]: true } : only(view));
  set({ panelOpen: true, schedulesOpen: false });
}

/** The changes, from their list. */
export function showChanges() {
  showTab("changes");
  set((s) => ({ changesSeq: s.changesSeq + 1 }));
}

/** Adds a view to those shown together, or takes it away; the last one stays. */
export function toggleView(view: PanelView) {
  const next = { ...state.panelViews, [view]: !state.panelViews[view] };
  if (!PANEL_VIEWS.some((v) => next[v])) return;
  if (view === "project" && next.project) readFor(state.panelTab);
  setPanel(next);
}

export function setTaskView(place: keyof State["taskViews"], view: TaskView) {
  const taskViews = { ...state.taskViews, [place]: view };
  localStorage.setItem(TASK_VIEWS_KEY, JSON.stringify(taskViews));
  set({ taskViews });
}

/** How long a row that was pointed at stays marked. */
const MARK_MS = 1800;

/** Unfolds a task in the list of the open chat and brings its row into view: from a link, the palette, the map. `from`:
 *  the task whose row the link stood in, which the row offers as the way back. */
export function openCard(id: number, from: number | null = null) {
  if (!findCard(state, id)) return;
  showView("tasks");
  setTaskView(state.groups.find((g) => g.id === state.active)?.project == null ? "main" : "thread", "list");
  set({ member: null, taskDetail: id, taskFrom: from === id ? null : from, openCard: id });
  setTimeout(() => {
    if (state.openCard === id) set({ openCard: null });
  }, MARK_MS);
}

/** A click on a task's row: unfolds it in place, or folds it again. One is unfolded at a time. */
export function toggleCard(id: number) {
  set({ taskDetail: state.taskDetail === id ? null : id, taskFrom: null });
}

export function openSettings() {
  showTab("settings");
}

export function appSettings(open: boolean | SettingsSection) {
  set({ appSettings: open === false ? null : open === true ? SETTINGS_SECTIONS[0] : open });
}

export function newGroup(open: boolean) {
  set({ creating: open });
}

export function togglePanel() {
  set((s) => ({ panelOpen: !s.panelOpen }));
}

/** A library document in the 资料 tab (a `lib:` link). */
export function openLibrary(name: string) {
  showTab("library");
  set({ libraryOpen: name });
}

export function libraryOpened() {
  set({ libraryOpen: null });
}

/** Opens the built-in viewer on a static list of images/videos (null closes it). */
export function viewImages(images: ViewerImage[] | null, index = 0) {
  set((s) => ({
    viewer: images?.length ? { mode: "static", images, index, seq: (s.viewer?.seq ?? 0) + 1 } : null,
  }));
}

/** Opens the built-in viewer across all images and videos in `groupId`'s chat history. */
export function viewChatMedia(groupId: number, initialKey: string, fallback: ViewerImage) {
  set((s) => ({
    viewer: { mode: "chat", groupId, initialKey, fallback, seq: (s.viewer?.seq ?? 0) + 1 },
  }));
}
