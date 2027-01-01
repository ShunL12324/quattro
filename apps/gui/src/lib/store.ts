// App state: a small external store fed by the daemon's event stream.
import { readChanges } from "./store/changes";
import { reply, send, updateDraft, upload } from "./store/composer";
import { goOn, loadUsageSettings, remoteHost, start, switchNow } from "./store/connection";
import { prepareGroup, select } from "./store/conversations";
import { closeThread } from "./store/events";
import { loadOlder, loadThrough } from "./store/history";
import {
  closeMember,
  liveRun,
  loadMembers,
  loadOffice,
  openMember,
  retryMember,
  runShown,
  showMemberLog,
} from "./store/members";
import { beginThread, fork, newThread, open } from "./store/navigation";
import {
  choosePlace,
  closePlace,
  foldPanel,
  layPanelOver,
  openPlace,
  showTab,
  togglePanel,
  toggleView,
} from "./store/panel";
import { reload } from "./store/projects";
import { closeSchedules, openSchedules, refreshSchedules, stopSchedule } from "./store/schedules";
import { fail } from "./store/state";
import { loadAsks, loadCardBody, loadClosedCards, loadProjectCards } from "./store/tasks";
import {
  appSettings,
  libraryOpened,
  newGroup,
  openCard,
  openLibrary,
  openSettings,
  setTaskView,
  showChanges,
  toggleCard,
  viewChatMedia,
  viewImages,
} from "./store/views";
export { liveKey } from "./store/merge";
export { threadToOpen } from "./store/navigation";
export { placeAlone } from "./store/panel";
export {
  EMPTY,
  findCard,
  finishedCards,
  groupChanges,
  projectCards,
  type Teammate,
  teamOf,
  workingMembers,
} from "./store/selectors";
export {
  CACHED_VIEWS,
  ChatGroup,
  type Draft,
  getState,
  InTaskContext,
  lastReadOf,
  PANEL_VIEWS,
  type PanelView,
  type State,
  type TaskView,
  type Upload,
  useHostEpoch,
  useStore,
  useTeam,
  type ViewerImage,
} from "./store/state";

export const actions = {
  liveRun,
  start,
  reload,
  prepareGroup,
  select,
  open,
  newThread,
  fork,
  send,
  beginThread,
  closeThread,
  openMember,
  closeMember,
  retryMember,
  loadMembers,
  loadOffice,
  loadProjectCards,
  loadAsks,
  loadClosedCards,
  showTab,
  readChanges,
  showChanges,
  toggleView,
  choosePlace,
  openPlace,
  closePlace,
  setTaskView,
  openCard,
  loadCardBody,
  openSettings,
  loadUsageSettings,
  appSettings,
  newGroup,
  showMemberLog,
  runShown,
  toggleCard,
  togglePanel,
  foldPanel,
  layPanelOver,
  reply,
  draft: updateDraft,
  upload,
  loadThrough,
  loadOlder,
  openLibrary,
  libraryOpened,
  remoteHost,
  switchNow,
  goOn,
  fail,
  viewImages,
  viewChatMedia,
  openSchedules,
  closeSchedules,
  refreshSchedules,
  stopSchedule,
};
