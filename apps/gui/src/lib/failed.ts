// The task a failed turn was at, by one rule for the task list, the maps and the chat's Retry.
import { type Card, errorText, type Member, type Message } from "./api";
import { cardStanding, leafCards } from "./cards";
import { noticeOf } from "./notice";
import { actions, getState } from "./store";

export interface FailedTask {
  card: number;
  member: string;
  /** What went wrong, as the engine said it. */
  error: string;
  /** The run and when it broke off, where the chat tells. */
  run?: number;
  at?: string;
}

interface Of {
  members: Record<number, Member[]>;
  cards: Record<number, Card[]>;
  /** As far as they are read: none of a thread nobody has opened. */
  messages?: Record<number, Message[]>;
}

/** What the chat says of the last failed turn of `member`: undefined when nothing read so far tells. */
function lastFailure(messages: Message[], member: string) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const n = noticeOf(messages[i]);
    if (n?.code === "turn_failed" && n.params.member === member) {
      return { card: n.params.card?.id, run: n.params.run, at: messages[i].created_at };
    }
  }
  return undefined;
}

/** The tasks of a thread whose last turn failed. One that waits for the boss, is handed in or has a reported problem
 *  says that instead. Where nothing tells which of several tasks the turn was at, none is named. */
export function failedTasks({ members, cards, messages }: Of, thread: number): FailedTask[] {
  const all = cards[thread] ?? [];
  return (members[thread] ?? []).flatMap((m) => {
    if (m.status !== "error") return [];
    const last = lastFailure(messages?.[thread] ?? [], m.name);
    const mine = all.filter((c) => c.assignee === m.name);
    const going = leafCards(mine).filter((c) => c.status === "doing" && cardStanding(c) !== "handed");
    const card = last ? mine.find((c) => c.id === last.card) : going.length === 1 ? going[0] : undefined;
    if (!card || card.open?.kind === "problem") return [];
    if (["done", "dropped", "boss", "handed"].includes(cardStanding(card))) return [];
    return [{ card: card.id, member: m.name, error: m.activity, run: last?.run, at: last?.at }];
  });
}

/** Runs a member's failed turn again. */
export const retryTurn = (thread: number, member: string) =>
  void getState()
    .api?.memberAction(thread, member, "retry")
    .catch((e: unknown) => actions.fail(errorText(e)));
