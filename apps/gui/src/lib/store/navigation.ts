import i18n from "../../i18n";
import type { Group } from "../api";
import { draftThread, mainOf, projectOf, threadsOf } from "../threads";
import { draftOf, NO_DRAFT, updateDraft } from "./composer";
import { select } from "./conversations";
import { applyEvent } from "./events";
import { lineOf, upsert } from "./merge";
import { moveFold } from "./panel";
import { type Draft, set, state } from "./state";

/** The thread each project was left on: opening the project goes back to it. */
const lastThread = new Map<number, number>();
/** What a project opens on: the thread it was left on, else main. */
export function threadToOpen(project: number) {
  const last = lastThread.get(project);
  return threadsOf(state.groups, project).some((g) => g.id === last) ? last! : project;
}

/** User opened a group (rail, palette, new group): always land in its conversation. */
export function open(id: number) {
  const g = state.groups.find((x) => x.id === id);
  if (g) lastThread.set(projectOf(g), id);
  const left = state.groups.find((x) => x.id === state.active);
  set({ member: null, place: null, schedulesOpen: false });
  const opened = select(id);
  // a new thread left before anything was written in it: nothing stays of it
  if (left?.draft && left.id !== id && !draftOf(left.id).text.trim() && !draftOf(left.id).files.length)
    applyEvent({ kind: "group_removed", group_id: left.id });
  return opened;
}

/** A new thread of the project, open and empty; `origin`: split off there. (One like it that has not
 *  begun is opened again.) */
export function newThread(project: number, origin: Group["origin"] = null) {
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
export function fork(groupId: number, message: number | null = null) {
  newThread(mainOf(state.groups, groupId), { thread: groupId, message });
}

/** The boss's first words in a new thread: it begins with them. What `left` keeps of the draft goes along. */
export async function beginThread(draft: Group, text: string, attachments: string[], left: (d: Draft) => Draft) {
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
  moveFold(draft.id, group.id);
  if (here) await open(group.id);
}
