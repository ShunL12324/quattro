import { stageCards } from "../cards";
import {
  PANEL_TAB_SPECS,
  type PanelPlace,
  type PanelTab,
  SETTINGS_SECTIONS,
  type SettingsSection,
} from "../model/navigation";
import { refreshChanges } from "./changes";
import { findCard, projectCards } from "./selectors";
import {
  type OpenStage,
  PANEL_KEY,
  PANEL_VIEWS,
  type PanelView,
  set,
  STAGE_PAGE,
  STAGES_KEY,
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

/** Shows a card's page (from a chat chip, the palette, a link, the board): of any thread of the open project. It lies
 *  over the chat; the side panel stays as it is. */
export function openCard(id: number) {
  if (!findCard(state, id)) return;
  set({ member: null, taskDetail: id, schedulesOpen: false });
}

/** Leaves a card's page; its row on the board comes into view, briefly marked. */
export function closeTask() {
  const card = findCard(state, state.taskDetail);
  if (!card) return set({ taskDetail: null });
  // a subtask is shown inside its parent, in the parent's stage
  const top = findCard(state, card.parent ?? null) ?? card;
  const { status } = top;
  // (the finished ones have a window of their own)
  if (status === "done") return set({ taskDetail: null });
  const page = STAGE_PAGE[status];
  const cards = projectCards(state, state.active!);
  const upTo = Math.ceil((stageCards(cards, status).findIndex((c) => c.id === top.id) + 1) / page) * page;
  setStageOpen(status, true);
  set((s) => ({
    taskDetail: null,
    openCard: top.id,
    stageShown: { ...s.stageShown, [status]: Math.max(upTo, s.stageShown[status]) },
  }));
  setTimeout(() => {
    if (state.openCard === top.id) set({ openCard: null });
  }, 1800);
}

export function setStageOpen(status: OpenStage, open: boolean) {
  if (state.stagesOpen[status] === open) return;
  const stagesOpen = { ...state.stagesOpen, [status]: open };
  localStorage.setItem(STAGES_KEY, JSON.stringify(stagesOpen));
  set({ stagesOpen });
}

export function showMoreCards(status: OpenStage) {
  set((s) => ({ stageShown: { ...s.stageShown, [status]: s.stageShown[status] + STAGE_PAGE[status] } }));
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
