import { reduced } from "../design/motion";
import { errorText } from "./api";
import { PANEL_LIES_OVER } from "../ui/useMediaQuery";
import { actions, findCard, getState } from "./store";
import { mainOf } from "./threads";

// Moves the caret to the conversation's composer (unless a dialog is open).
export function focusComposer() {
  if (document.querySelector("dialog[open]")) return;
  document
    .querySelector<HTMLTextAreaElement>(`[data-chat-group="${getState().active}"] .composer textarea`)
    ?.focus({ preventScroll: true });
}

export const chatMessageId = (groupId: number, id: number) => `g${groupId}-m${id}`;

/** Each open conversation's way to bring one of its messages into its drawn rows (its list is virtual:
 *  only the rows near the view are in the page). */
const revealers = new Map<number, (id: number, alive?: () => boolean) => Promise<HTMLElement | null>>();
let focusSeq = 0;

export function registerReveal(
  groupId: number,
  reveal: (id: number, alive?: () => boolean) => Promise<HTMLElement | null>,
) {
  revealers.set(groupId, reveal);
  return () => {
    if (revealers.get(groupId) === reveal) revealers.delete(groupId);
  };
}

/** Reveal a quoted message, decision or task reference, even outside the loaded history. */
export async function focusChatMessage(groupId: number, id: number, behavior: ScrollBehavior) {
  const seq = ++focusSeq;
  const alive = () => seq === focusSeq && getState().active === groupId;
  let row = document.getElementById(chatMessageId(groupId, id));
  if (row) row.scrollIntoView({ block: "center", behavior });
  else {
    try {
      // older pages first when it is further back than the loaded history
      await actions.loadThrough(groupId, id, alive);
    } catch (err) {
      if (alive()) actions.fail(errorText(err));
      return;
    }
    if (!alive()) return;
    row = (await revealers.get(groupId)?.(id, alive)) ?? null;
  }
  if (!row || !alive()) return;
  row.focus({ preventScroll: true });
  return row;
}

let jumpSeq = 0;
let closeOpenPages: (() => boolean) | null = null;

/** Registers how open detail pages are closed before jumping to a chat message (wired by App). */
export function registerPageCloser(close: () => boolean): () => void {
  closeOpenPages = close;
  return () => {
    if (closeOpenPages === close) closeOpenPages = null;
  };
}

/** Takes away what lies over the chat. */
function uncoverChat(): boolean {
  const closedPage = closeOpenPages?.() ?? false;
  // where the panel lies over the chat, a link in it would lead to what it covers
  const covers =
    getState().panelOpen && !!document.querySelector(".desktop.threaded") && matchMedia(PANEL_LIES_OVER).matches;
  if (covers) actions.togglePanel();
  return closedPage || covers;
}

const nextFrame = () =>
  new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 0);
  });

/** Opens a chat, at a message of it if one is named. Returns whether the jump completed without being superseded. */
export async function goTo(groupId: number, message: number | null = null): Promise<boolean> {
  const seq = ++jumpSeq;
  const closed = uncoverChat();
  // (Schedules stands in place of the open chat, which is drawn anew after it)
  const switched = getState().active !== groupId || getState().schedulesOpen;
  if (switched) await actions.open(groupId);
  if (seq !== jumpSeq || getState().active !== groupId) return false;
  if (message !== null) {
    await jumpToMessage(groupId, message, closed || switched);
    return getState().active === groupId;
  }
  return true;
}

/** Unfolds a task in the list of its thread. From inside another task (`from`) the list stays where it has both: the
 *  Main thread's has those of every open thread. `back`: it is the way back, and leaves none itself. */
export async function goToTask(id: number, from: number | null = null, back = false) {
  const s = getState();
  const card = findCard(s, id);
  if (!card) return;
  const thread = s.groups.find((g) => g.id === card.group_id);
  const listed = from !== null && !thread?.closed_at && s.active === mainOf(s.groups, card.group_id);
  if (s.active !== card.group_id && !listed && !(await goTo(card.group_id))) return;
  actions.openCard(id, back ? null : from);
}

/** Loads the chat back to a message if needed, then brings it to the middle and flashes it. */
export async function jumpToMessage(groupId: number, id: number, wait = false) {
  const seq = ++jumpSeq;
  const closed = uncoverChat();
  // Let closing detail pages and dialogs unmount so the chat is visible before scrolling and focusing it.
  if (closed || wait || document.querySelector("dialog[open]")) await nextFrame();
  if (seq !== jumpSeq || getState().active !== groupId) return;
  const target = await focusChatMessage(groupId, id, reduced() ? "instant" : "smooth");
  if (target) {
    target.classList.remove("flash");
    target.getBoundingClientRect();
    target.classList.add("flash");
  }
}
