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

/** Reveal a quoted message, decision or task reference, even outside the mounted history. */
export async function focusChatMessage(groupId: number, id: number, behavior: ScrollBehavior) {
  const find = () => document.getElementById(chatMessageId(groupId, id));
  let row = find();
  if (!row) {
    try {
      await actions.loadThrough(groupId, id);
    } catch (err) {
      actions.fail(errorText(err));
      return;
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    row = find();
  }
  if (!row || getState().active !== groupId || getState().view !== "chat") return;
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: "center", behavior });
  return row;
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
