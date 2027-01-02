// The side panel: whether it is open beside the chat, and which of its pages shows.
import { type PanelPage } from "../model/navigation";
import { refreshChanges } from "./changes";
import { PANEL_FOLDS_KEY, set, state } from "./state";

/** Goes to a page of the panel, and opens the panel for it. */
export function showPage(panelPage: PanelPage) {
  if (panelPage === "changes" && state.active !== null) void refreshChanges(state.active);
  set({ panelPage, schedulesOpen: false, panelOpen: true });
}

/** A page over the chat needs the panel's place, or gives it back. */
export function foldPanel(folded: boolean) {
  set({ panelOpen: !folded });
}

/** Whether a thread opens with the panel: as the boss left it there, else folded once it is closed. */
const opensWith = (id: number): boolean =>
  !(state.panelFolds[id] ?? !!state.groups.find((x) => x.id === id)?.closed_at);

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
