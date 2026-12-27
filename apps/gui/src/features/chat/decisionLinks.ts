// Links boss answers to open decisions the same way the daemon closes them (`store::open_asks`).
import type { Message } from "../../lib/api";

/**
 * Links boss answers to decisions the same way the daemon closes them (`store::open_asks`):
 * an option pick (`m.answer`), an explicit reply (`reply_to`), or a plain boss message that
 * reaches the asker (no `@`, `@all`, or `@asker`) for that asker's latest open question.
 */
export function linkDecisionAnswers(
  messages: readonly Message[],
  byId: { get(id: number): Message | undefined },
): { choices: Map<number, string>; replies: Map<number, string> } {
  const choices = new Map<number, string>();
  const replies = new Map<number, string>();
  const openByAsker = new Map<string, number>();
  const closeIfLatest = (askId: number) => {
    const asker = byId.get(askId)?.sender;
    if (asker && openByAsker.get(asker) === askId) {
      openByAsker.delete(asker);
      return;
    }
    for (const [sender, id] of openByAsker) {
      if (id === askId) {
        openByAsker.delete(sender);
        break;
      }
    }
  };
  for (const m of messages) {
    if (m.kind === "ask") {
      openByAsker.set(m.sender, m.id);
      continue;
    }
    if (m.answer) {
      choices.set(m.answer.ask, m.answer.choice);
      closeIfLatest(m.answer.ask);
    } else if (m.sender === "boss" && m.reply_to && byId.get(m.reply_to)?.kind === "ask") {
      if (m.text.trim() && !replies.has(m.reply_to) && !choices.has(m.reply_to)) replies.set(m.reply_to, m.text);
      closeIfLatest(m.reply_to);
    } else if (m.sender === "boss" && !m.reply_to && m.kind !== "system" && openByAsker.size) {
      const mentions = m.mentions ?? [];
      const toAll = mentions.length === 0 || mentions.includes("all");
      for (const [asker, askId] of [...openByAsker]) {
        if (toAll || mentions.includes(asker)) {
          if (m.text.trim() && !replies.has(askId) && !choices.has(askId)) replies.set(askId, m.text);
          openByAsker.delete(asker);
        }
      }
    }
  }
  return { choices, replies };
}
