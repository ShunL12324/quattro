// App state: a small external store fed by the daemon's event stream.
import i18n from "../i18n";
import { type Api, errorText, type Group, type RemoteHostStatus } from "./api";
import { batched } from "./batch";
import { followAppLanguage, syncImLang } from "./im";
import { readChanges } from "./store/changes";
import { draftOf, NO_DRAFT, reply, send, updateDraft, upload } from "./store/composer";
import { groupReads, prepareGroup, select } from "./store/conversations";
import { applyEvent } from "./store/events";
import { loadOlder, loadThrough, rememberTails } from "./store/history";
import { closeMember, liveRun, loadOffice, openMember, runShown, showMemberLog } from "./store/members";
import { lineOf, upsert } from "./store/merge";
import { reload } from "./store/projects";
import { type Draft, fail, getState, set, state, together } from "./store/state";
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
import { draftThread, mainOf, projectOf, threadsOf } from "./threads";

export { liveKey } from "./store/merge";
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

/** The thread each project was left on: opening the project goes back to it. */
const lastThread = new Map<number, number>();
/** What a project opens on: the thread it was left on, else main. */
export function threadToOpen(project: number) {
  const last = lastThread.get(project);
  return threadsOf(state.groups, project).some((g) => g.id === last) ? last! : project;
}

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

/** User opened a group (rail, palette, new group): always land in its conversation. */
function open(id: number) {
  const g = state.groups.find((x) => x.id === id);
  if (g) lastThread.set(projectOf(g), id);
  const left = state.groups.find((x) => x.id === state.active);
  set({ member: null });
  const opened = select(id);
  // a new thread left before anything was written in it: nothing stays of it
  if (left?.draft && left.id !== id && !draftOf(left.id).text.trim() && !draftOf(left.id).files.length)
    applyEvent({ kind: "group_removed", group_id: left.id });
  return opened;
}

/** A new thread of the project, open and empty; `origin`: split off there. (One like it that has not
 *  begun is opened again.) */
function newThread(project: number, origin: Group["origin"] = null) {
  const main = state.groups.find((g) => g.id === project);
  if (!main) return;
  const same = (g: Group) => g.origin?.thread === origin?.thread && g.origin?.message === origin?.message;
  let draft = state.groups.find((g) => g.draft && g.project === project && same(g));
  for (let n = 0; !draft; n++) {
    const next = draftThread(main, i18n.t("app:threads.new"), origin, n);
    if (!state.groups.some((g) => g.id === next.id)) draft = next;
  }
  const { id } = draft;
  if (!state.groups.includes(draft)) set((s) => ({ groups: upsert(s.groups, draft) }));
  void open(id);
}

/** Splits a thread off a chat, at a message or as it is now. */
function fork(groupId: number, message: number | null = null) {
  newThread(mainOf(state.groups, groupId), { thread: groupId, message });
}

/** The boss's first words in a new thread: it begins with them. What `left` keeps of the draft goes along. */
async function beginThread(draft: Group, text: string, attachments: string[], left: (d: Draft) => Draft) {
  const { group, message } = await state.api!.beginThread(draft.project!, text, attachments, draft.origin);
  updateDraft(draft.id, left);
  const { [draft.id]: rest = NO_DRAFT, ...drafts } = state.drafts;
  const { [draft.id]: team, ...members } = state.members;
  const here = state.active === draft.id;
  set((s) => ({
    drafts: { ...drafts, [group.id]: rest },
    groups: upsert(
      s.groups.filter((g) => g.id !== draft.id),
      // (its row shows them at once, whichever comes first: this answer or the message's event)
      { ...lineOf(message, group), ...s.groups.find((g) => g.id === group.id), ...group },
    ),
    members: { ...members, [group.id]: members[group.id] ?? team },
    messages: { ...s.messages, [group.id]: upsert(s.messages[group.id], message) },
  }));
  if (here) await open(group.id);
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
