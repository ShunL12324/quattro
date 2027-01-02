// The side panel: whether it is open beside the chat. And the large windows over the chat: the thread's changed files,
// and the project's members, documents and settings.
import { type Place } from "../model/navigation";
import { refreshChanges } from "./changes";
import { PANEL_FOLDS_KEY, set, state } from "./state";

/** Opens one of the large windows, in place of the one that is open. */
export function openPlace(place: Place) {
  if (place === "changes" && state.active !== null) void refreshChanges(state.active);
  set({ place, schedulesOpen: false });
}

export function closePlace() {
  set({ place: null });
}

/** A link leads to the tasks. */
export function showTasks() {
  set({ panelOpen: true, schedulesOpen: false });
}

/** Whether a thread opens with the panel: as the boss left it there, else folded where it has nothing to show. */
function opensWith(id: number): boolean {
  const kept = state.panelFolds[id];
  if (kept !== undefined) return !kept;
  const g = state.groups.find((x) => x.id === id);
  if (!g || g.project === undefined) return true;
  if (g.closed_at || g.draft) return false;
  return (g.work?.steps.total ?? state.cards[id]?.length) !== 0;
}

/** A thread opens. The panel is folded or not as it opens, and stays so while the boss is there; over the conversation
 *  (a narrow window) it stays as it is. */
export function panelFor(id: number) {
  if (!state.panelOver) set({ panelOpen: opensWith(id) });
}

/** The window became too narrow for the panel, which then lies over the conversation, or has room for it again. */
export function layPanelOver(panelOver: boolean) {
  if (panelOver === state.panelOver) return;
  set({ panelOver });
  if (panelOver) set({ panelOpen: false });
  else if (state.active !== null) panelFor(state.active);
}

function keepFolds(panelFolds: Record<number, boolean>) {
  // (a thread not begun has no id of its own yet)
  const begun = Object.entries(panelFolds).filter(([id]) => !state.groups.find((g) => g.id === Number(id))?.draft);
  localStorage.setItem(PANEL_FOLDS_KEY, JSON.stringify(Object.fromEntries(begun)));
  set({ panelFolds });
}

/** The boss opens or folds the panel: it is so again when they come back to the thread. */
export function togglePanel() {
  const panelOpen = !state.panelOpen;
  set({ panelOpen });
  if (state.active !== null && !state.panelOver) keepFolds({ ...state.panelFolds, [state.active]: !panelOpen });
}

/** What the boss chose in a thread goes with it to its new id (`null`: it is gone). */
export function moveFold(from: number, to: number | null) {
  const { [from]: kept, ...panelFolds } = state.panelFolds;
  if (kept === undefined) return;
  keepFolds(to === null ? panelFolds : { ...panelFolds, [to]: kept });
}
