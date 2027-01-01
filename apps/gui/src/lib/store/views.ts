import { SETTINGS_SECTIONS, type SettingsSection } from "../model/navigation";
import { showTab } from "./panel";
import { findCard } from "./selectors";
import { set, type State, state, TASK_VIEWS_KEY, type TaskView, type ViewerImage } from "./state";

/** The changes, from their list. */
export function showChanges() {
  showTab("changes");
  set((s) => ({ changesSeq: s.changesSeq + 1 }));
}

export function setTaskView(place: keyof State["taskViews"], view: TaskView) {
  const taskViews = { ...state.taskViews, [place]: view };
  localStorage.setItem(TASK_VIEWS_KEY, JSON.stringify(taskViews));
  set({ taskViews });
}

/** Shows a card's page (from a chat chip, the palette, a link, the board): of any thread of the open project. It lies
 *  over the chat, and the side panel is there beside it where there is room. */
export function openCard(id: number) {
  if (!findCard(state, id)) return;
  set((s) => ({ member: null, taskDetail: id, schedulesOpen: false, panelOpen: s.panelOpen || !s.panelOver }));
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

export function openSettings() {
  showTab("settings");
}

export function appSettings(open: boolean | SettingsSection) {
  set({ appSettings: open === false ? null : open === true ? SETTINGS_SECTIONS[0] : open });
}

export function newGroup(open: boolean) {
  set({ creating: open });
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
