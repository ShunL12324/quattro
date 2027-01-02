import { SETTINGS_SECTIONS, type SettingsSection } from "../model/navigation";
import { openPlace } from "./panel";
import { set, type ViewerImage } from "./state";

/** The changed files, from the first one. */
export function showChanges() {
  openPlace("changes");
  set((s) => ({ changesSeq: s.changesSeq + 1 }));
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
