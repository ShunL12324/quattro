// The side panel: what it shows, and whether it is open. It shows the open thread's things; the project's members and
// documents (opened from the project's head) take it for a while, with a way back to what was there.
import {
  isProjectPlace,
  PANEL_TAB_SPECS,
  type PanelPlace,
  type PanelTab,
  type ProjectPlace,
} from "../model/navigation";
import { refreshChanges } from "./changes";
import { PANEL_FOLDS_KEY, PANEL_KEY, PANEL_VIEWS, type PanelView, set, state } from "./state";

type Views = Record<PanelView, boolean>;
const only = (view: PanelView): Views => ({ tasks: false, members: false, project: false, [view]: true });

/** Which of the project's places has the panel to itself. */
export function placeAlone({
  panelViews: v,
  panelTab,
}: {
  panelViews: Views;
  panelTab: PanelTab;
}): ProjectPlace | null {
  if (v.tasks || v.members === v.project) return null;
  if (v.members) return "members";
  return panelTab === "library" ? "library" : null;
}

/** What the side panel shows, kept for the next start. */
function setPanel(panelViews: Views, panelTab = state.panelTab) {
  localStorage.setItem(PANEL_KEY, JSON.stringify({ ...panelViews, tab: panelTab }));
  set({ panelViews, panelTab, wayBack: null });
}

function readFor(tab: PanelTab) {
  if (PANEL_TAB_SPECS[tab].refreshesChanges && state.active !== null) void refreshChanges(state.active);
}

/** The project's members or documents, alone in the panel. From one to the other the way back stays the same. */
export function openPlace(place: ProjectPlace) {
  const { panelViews, panelTab, panelOpen, wayBack } = state;
  const back = placeAlone(state) ? (wayBack ?? { ...THREAD, panelOpen: true }) : { panelViews, panelTab, panelOpen };
  set({
    panelViews: only(place === "members" ? "members" : "project"),
    panelTab: place === "library" ? "library" : back.panelTab,
    wayBack: { ...back, panelOpen: panelOpen && back.panelOpen },
    panelOpen: true,
    schedulesOpen: false,
  });
}

const THREAD = { panelViews: only("tasks"), panelTab: "changes" as PanelTab };

/** Back to what the panel showed before, or folded as it was. */
export function closePlace() {
  const { panelOpen, ...back } = state.wayBack ?? { ...THREAD, panelOpen: true };
  set({ ...back, panelOpen, wayBack: null });
}

/** A tab of the side panel was chosen: it has the panel to itself. */
export function choosePlace(place: PanelPlace) {
  if (isProjectPlace(place)) return openPlace(place);
  if (place === "tasks") return setPanel(only("tasks"));
  readFor(place);
  setPanel(only("project"), place);
}

/** A link leads to one of the project's tabs. Views that are shown together stay. */
export function showTab(panelTab: PanelTab) {
  const several = PANEL_VIEWS.filter((v) => state.panelViews[v]).length > 1;
  if (panelTab === "library" && !several) return openPlace("library");
  readFor(panelTab);
  setPanel(several ? { ...state.panelViews, project: true } : only("project"), panelTab);
  set({ panelOpen: true, schedulesOpen: false });
}

/** A link leads to the tasks. */
export function showTasks() {
  setPanel(
    PANEL_VIEWS.filter((v) => state.panelViews[v]).length > 1 ? { ...state.panelViews, tasks: true } : only("tasks"),
  );
  set({ panelOpen: true, schedulesOpen: false });
}

/** Adds a view to those shown together, or takes it away; the last one stays. `tab`: the project's tab it adds. */
export function toggleView(view: PanelView, tab?: PanelTab) {
  const next = { ...state.panelViews, [view]: !!tab || !state.panelViews[view] };
  if (!PANEL_VIEWS.some((v) => next[v])) return;
  if (view === "project" && next.project) readFor(tab ?? state.panelTab);
  setPanel(next, tab);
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
 *  (a narrow window) it stays as it is. One with the project's members or documents stays open. */
export function panelFor(id: number) {
  if (state.panelOver) return;
  const panelOpen = opensWith(id);
  if (!state.panelOpen || !placeAlone(state)) return set({ panelOpen });
  set({ wayBack: { ...(state.wayBack ?? THREAD), panelOpen } });
}

/** The window became too narrow for the panel, which then lies over the conversation, or has room for it again. */
export function layPanelOver(panelOver: boolean) {
  if (panelOver === state.panelOver) return;
  set({ panelOver });
  if (panelOver) set({ panelOpen: false });
  else if (state.active !== null) panelFor(state.active);
}

/** The app folds the panel or opens it: nothing the boss chose. */
export function foldPanel(folded: boolean) {
  set({ panelOpen: !folded });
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
  set((s) => ({ panelOpen, wayBack: s.wayBack && panelOpen ? { ...s.wayBack, panelOpen } : s.wayBack }));
  if (state.active !== null && !state.panelOver) keepFolds({ ...state.panelFolds, [state.active]: !panelOpen });
}

/** What the boss chose in a thread goes with it to its new id (`null`: it is gone). */
export function moveFold(from: number, to: number | null) {
  const { [from]: kept, ...panelFolds } = state.panelFolds;
  if (kept === undefined) return;
  keepFolds(to === null ? panelFolds : { ...panelFolds, [to]: kept });
}
