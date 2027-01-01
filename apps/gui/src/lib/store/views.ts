import { PANEL_TAB_SPECS, type PanelTab, SETTINGS_SECTIONS, type SettingsSection } from "../model/navigation";
import { refreshChanges } from "./changes";
import { findCard } from "./selectors";
import { PANEL_VIEWS, type PanelView, set, state, type ViewerImage, VIEWS_KEY } from "./state";

/** A tab of the side panel, shown. */
export function showTab(panelTab: PanelTab) {
  if (PANEL_TAB_SPECS[panelTab].refreshesChanges && state.active !== null) void refreshChanges(state.active);
  showView("project");
  set({ panelOpen: true, panelTab, schedulesOpen: false });
}

/** The changes, from their list. */
export function showChanges() {
  showTab("changes");
  set((s) => ({ changesSeq: s.changesSeq + 1 }));
}

/** Turns a view of the side panel on or off. The last one goes with the panel, and is back when that opens. */
export function toggleView(view: PanelView) {
  const panelViews = { ...state.panelViews, [view]: !state.panelViews[view] };
  if (!PANEL_VIEWS.some((v) => panelViews[v])) return set({ panelOpen: false });
  localStorage.setItem(VIEWS_KEY, JSON.stringify(panelViews));
  set({ panelViews });
}

export function showView(view: PanelView) {
  if (!state.panelViews[view]) toggleView(view);
}

/** Shows a card's page (from a chat chip, the palette, a link, the board): of any thread of the open project. */
export function openCard(id: number) {
  if (!findCard(state, id)) return;
  showView("tasks");
  set({ member: null, taskDetail: id, schedulesOpen: false });
}

/** Leaves a card's page; its row on the board comes into view, briefly marked. */
export function closeTask() {
  const card = findCard(state, state.taskDetail);
  if (!card) return set({ taskDetail: null });
  // a finished subtask is not in the list, its parent is (the finished tasks have a window of their own)
  const left = card.status === "done" ? findCard(state, card.parent ?? null) : card;
  if (!left || left.status === "done") return set({ taskDetail: null });
  set({ taskDetail: null, openCard: left.id });
  setTimeout(() => {
    if (state.openCard === left.id) set({ openCard: null });
  }, 1800);
}

/** Unfolds the Tasks line of a thread, or folds it (null). */
export function unfoldTasks(tasksOpenIn: number | null) {
  set({ tasksOpenIn });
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
