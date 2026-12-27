// App state: a small external store fed by the daemon's event stream.
import { type Api, errorText, type RemoteHostStatus } from "./api";
import { batched } from "./batch";
import { followAppLanguage, syncImLang } from "./im";
import { readChanges } from "./store/changes";
import { reply, send, updateDraft, upload } from "./store/composer";
import { groupReads, prepareGroup, select } from "./store/conversations";
import { applyEvent } from "./store/events";
import { loadOlder, loadThrough, rememberTails } from "./store/history";
import { closeMember, liveRun, loadOffice, openMember, runShown, showMemberLog } from "./store/members";
import { beginThread, fork, newThread, open } from "./store/navigation";
import { reload } from "./store/projects";
import { fail, getState, set, state, together } from "./store/state";
import { loadAsks, loadCardBody, loadClosedCards, loadProjectCards } from "./store/tasks";
import {
  appSettings,
  closeTask,
  libraryOpened,
  newGroup,
  openCard,
  openLibrary,
  openSettings,
  setStageOpen,
  showChanges,
  showMoreCards,
  showTab,
  showView,
  togglePanel,
  toggleView,
  viewChatMedia,
  viewImages,
} from "./store/views";

export { liveKey } from "./store/merge";
export { threadToOpen } from "./store/navigation";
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
  type OpenStage,
  PANEL_VIEWS,
  type PanelTab,
  type PanelView,
  type SettingsSection,
  STAGE_PAGE,
  type State,
  type Upload,
  useHostEpoch,
  useStore,
  useTeam,
  type ViewerImage,
} from "./store/state";

function start(api: Api) {
  rememberTails();
  set({ api, changes: {}, connected: null, error: null, liveRuns: {} });
  followAppLanguage(getState);
  const refresh = () => {
    void reload().catch((e) => fail(errorText(e)));
    // a daemon that started handing over before this connection (the app asked it at launch)
    void api.health().then(
      (h) => api === state.api && set({ draining: !!h.draining, waitsFor: h.waits_for ?? [] }),
      () => undefined,
    );
    void api.paused().then(
      (pause) => api === state.api && set({ pause }),
      () => undefined,
    );
    // remote control: this computer as host, and the computers it uses
    void api.remoteHost().then(
      (remoteHost) => api === state.api && set({ remoteHost }),
      () => undefined,
    );
    // the engines' allowances (an older daemon has none)
    void api.quota().then(
      (list) => api === state.api && set({ quota: Object.fromEntries(list.map((q) => [q.engine, q])) }),
      () => undefined,
    );
    // the IM channels, and the app's language for what they say
    void api.im().then(
      (im) => {
        if (api !== state.api) return;
        set({ im });
        syncImLang(api, state.im);
      },
      () => undefined,
    );
  };
  const close = api.events(
    batched((events) => together(() => events.forEach(applyEvent))),
    (connected) => {
      const reconnect = connected && state.connected === false;
      if (reconnect) {
        rememberTails();
        groupReads.delete(api);
      }
      // A final run event may have been missed. Open logs must read the latest status again.
      set({ connected, ...(reconnect && { liveRuns: {}, runSeq: state.runSeq + 1 }) });
      if (reconnect) refresh();
    },
  );
  refresh();
  return close;
}

/** Reads which usage scripts are set (an older daemon knows of none). */
async function loadUsageSettings() {
  const usageSettings = await state.api?.usageSettings().catch(() => null);
  if (usageSettings) set({ usageSettings });
}

/** This computer's remote control as the daemon just answered (its event follows). */
function remoteHost(remoteHost: RemoteHostStatus) {
  set({ remoteHost });
}

const switchNow = () => state.api?.switchNow().catch((e) => fail(errorText(e)));

/** Ends the pause of a project or of everything on this computer (null). */
async function goOn(project: number | null) {
  const { api } = state;
  if (!api) return;
  try {
    const pause = await api.goOn(project);
    if (api === state.api) set({ pause });
  } catch (e) {
    fail(errorText(e));
  }
}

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
  openMember,
  closeMember,
  loadOffice,
  loadProjectCards,
  loadAsks,
  loadClosedCards,
  showTab,
  readChanges,
  showChanges,
  toggleView,
  showView,
  openCard,
  closeTask,
  setStageOpen,
  showMoreCards,
  loadCardBody,
  openSettings,
  loadUsageSettings,
  appSettings,
  newGroup,
  showMemberLog,
  runShown,
  togglePanel,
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
};
