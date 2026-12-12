// Small helpers of the 任务 tab.
import { type Card, type Message } from "../../lib/api";
import { previewText } from "../../lib/format";
import { noticeText } from "../../lib/notice";

/** The icon of a card's stage (design/js/lib/icons.js `stage-*`). */
export const stageIcon = (c: Card) =>
  c.status === "done" ? "stage-done" : c.status === "doing" ? "stage-active" : "stage-queued";

/** A message as a card's detail quotes it: a notice in the app's language, as the chat says it. */
export const relatedText = (m: Message) => (m.kind === "system" ? noticeText(m) : previewText(m));
