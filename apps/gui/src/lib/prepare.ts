import type { PointerEvent } from "react";

import { actions } from "./store";

/** How long the pointer rests on a row before its chat is prepared (a pass over the list prepares none). */
const REST = 80;
let resting: ReturnType<typeof setTimeout> | undefined;

/** For a row that opens a chat: rested on or focused, the chat is read and drawn out of sight, so the
 *  click only has to show it. */
export const prepares = (chat: () => number) => ({
  onPointerEnter(e: PointerEvent) {
    if (e.pointerType !== "mouse") return;
    clearTimeout(resting);
    resting = setTimeout(() => void actions.prepareGroup(chat()), REST);
  },
  onPointerLeave: () => clearTimeout(resting),
  onFocus: () => void actions.prepareGroup(chat()),
});
