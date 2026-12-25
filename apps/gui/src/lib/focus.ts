import { reduced } from "../design/motion";
import { errorText } from "./api";
import { actions, getState } from "./store";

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
  if (!row || !alive() || getState().view === "office") return;
  row.focus({ preventScroll: true });
  return row;
}

/** Opens a chat, at a message of it if one is named. */
export async function goTo(groupId: number, message: number | null = null) {
  if (getState().active !== groupId) await actions.open(groupId);
  if (message !== null) await jumpToMessage(groupId, message);
}

/** Loads the chat back to a message if needed, then brings it to the middle and flashes it. */
export async function jumpToMessage(groupId: number, id: number) {
  const target = await focusChatMessage(groupId, id, reduced() ? "instant" : "smooth");
  if (target) {
    target.classList.remove("flash");
    void target.offsetWidth;
    target.classList.add("flash");
  }
}
