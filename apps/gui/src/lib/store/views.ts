import { SETTINGS_SECTIONS, type SettingsSection } from "../model/navigation";
import { openPlace, showTasks } from "./panel";
import { findCard } from "./selectors";
import { set, type State, state, TASK_VIEWS_KEY, type TaskView, type ViewerImage } from "./state";

/** The changed files, from the first one. */
export function showChanges() {
  openPlace("changes");
  set((s) => ({ changesSeq: s.changesSeq + 1 }));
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
  showTasks();
  setTaskView(state.groups.find((g) => g.id === state.active)?.project == null ? "main" : "thread", "list");
  set({ member: null, place: null, taskDetail: id, taskFrom: from === id ? null : from, openCard: id });
  setTimeout(() => {
    if (state.openCard === id) set({ openCard: null });
  }, MARK_MS);
}

/** A click on a task's row: unfolds it in place, or folds it again. One is unfolded at a time. */
export function toggleCard(id: number) {
  set({ taskDetail: state.taskDetail === id ? null : id, taskFrom: null });
}

export function openSettings() {
  openPlace("settings");
}

export function appSettings(open: boolean | SettingsSection) {
  set({ appSettings: open === false ? null : open === true ? SETTINGS_SECTIONS[0] : open });
}

export function newGroup(open: boolean) {
  set({ creating: open });
}

/** A library document in the window of the project's knowledge (a `lib:` link). */
export function openLibrary(name: string) {
  openPlace("library");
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
