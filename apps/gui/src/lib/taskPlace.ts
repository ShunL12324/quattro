// Where a task is in the chat: what waits there, else what came of it, else where it was spoken of last.
import type { Card, Message } from "./api";
import { failedTasks, goToFailure } from "./failed";
import { goTo } from "./focus";
import { findCard, getState } from "./store";

const NEAR = 200;

/** Whether the words of a message name the task (code in them does not count). */
function names(id: number) {
  const ref = new RegExp(`(^|[^\\w&/#])#(?:card-)?${id}\\b`);
  return (m: Message) => m.text.split(/(```[\s\S]*?```|`[^`\n]*`)/g).some((part, i) => i % 2 === 0 && ref.test(part));
}

const newest = (list: Message[]) => list.reduce<Message | undefined>((a, b) => (a && a.id > b.id ? a : b), undefined);

/** The message that spoke of the task last; of one nobody spoke of, the first after it was made. */
async function spokenOf(card: Card): Promise<number | null> {
  const s = getState();
  const loaded = s.messages[card.group_id] ?? [];
  const found = (await s.api?.messages(card.group_id, { card: card.id, limit: NEAR }).catch(() => undefined)) ?? [];
  const naming = [...found, ...loaded].filter(names(card.id));
  const said = newest(naming.filter((m) => m.kind !== "system")) ?? newest(naming);
  return (said ?? loaded.find((m) => m.created_at >= card.created_at))?.id ?? null;
}

/** Brings the chat to the task. `near`: a thread of its project, where that is not the open one. */
export async function goToTask(id: number, near?: number) {
  const s = getState();
  const card = findCard(s, id, near);
  if (!card) return;
  const thread = card.group_id;
  if (card.asks != null) {
    await goTo(thread, card.asks);
    return;
  }
  const failed = failedTasks(s, thread).find((f) => f.card === id);
  if (failed) return goToFailure(thread, failed.member);
  const said = card.open ?? card.result;
  if (said) await goTo(said.group_id ?? thread, said.message);
  else await goTo(thread, await spokenOf(card));
}
