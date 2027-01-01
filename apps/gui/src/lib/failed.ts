// The task a failed turn was at, by one rule for the task list, the maps and the chat's Retry.
import i18n from "../i18n";
import { type Card, engineFacts, type Member, type MemberRetry, type Message } from "./api";
import { cardStanding, leafCards } from "./cards";
import { repairKind } from "./engineError";
import { goTo, jumpToMessage } from "./focus";
import { runError } from "./format";
import { noticeOf } from "./notice";
import { actions, getState, liveKey } from "./store";
import type { RetryingMember } from "./store/state";

export interface FailedTask {
  card: number;
  member: string;
  engine: string;
  /** What went wrong, as the engine said it. */
  error: string;
  /** The run and when it broke off, where the chat tells. */
  run?: number;
  at?: string;
  /** The planned automatic retry while the member waits; null/absent when no retry is planned. */
  retry?: MemberRetry | null;
  /** How many automatic tries failed before giving up, from the last turn_failed notice. */
  tries?: number | null;
}

interface Of {
  members: Record<number, Member[]>;
  cards: Record<number, Card[]>;
  /** As far as they are read: none of a thread nobody has opened. */
  messages?: Record<number, Message[]>;
  /** Members whose failed turn was just retried (still queued or starting). */
  retrying?: Record<string, RetryingMember>;
}

/** True while a member's failed turn in `thread` is being retried (also while queued). */
export function isRetrying(
  s: { members: Record<number, Member[]>; retrying?: Record<string, RetryingMember> },
  thread: number,
  member: string,
): boolean {
  if (!s.retrying?.[liveKey(thread, member)]) return false;
  const m = s.members[thread]?.find((x) => x.name === member);
  return m?.status !== "working";
}

/** What the chat says of the last failed turn of `member`: undefined when nothing read so far tells. */
export function lastFailure(messages: Message[], member: string) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const n = noticeOf(messages[i]);
    if (n?.code === "turn_failed" && n.params.member === member) {
      return {
        message: messages[i].id,
        card: n.params.card?.id,
        run: n.params.run,
        at: messages[i].created_at,
        retry: n.params.retry,
        tries: n.params.tries,
      };
    }
  }
  return undefined;
}

/** Whether a failed turn is one that Quattro tries again by itself: a lost connection, which is then called so. */
export const isConnectionLost = (f: { retry?: MemberRetry | null; tries?: number | null }) =>
  !!f.retry || f.tries != null;

/** The same of the last turn of `member`, as far as the thread's messages are read. */
export function lostConnection(s: Pick<Of, "messages">, thread: number, member: string): boolean {
  return isConnectionLost(lastFailure(s.messages?.[thread] ?? [], member) ?? {});
}

/** What is to be repaired after an error of `engine`, in the app's language; null for every other error. */
export function repairTitle(engine: string, error: string): string | null {
  const kind = repairKind(error);
  return kind ? i18n.t(`app:inbox.repair.${kind}.title`, { engine: engineFacts(engine).name }) : null;
}

/** Why a turn of `engine` broke off, where there is room for one line: what is to be repaired, else the engine's own
 *  words. The chat's failure, opened, has the full text. */
export const failureTitle = (engine: string, error: string) => repairTitle(engine, error) ?? runError(error);

/** Why the last turn of `m` broke off, in words: a lost connection, else as `failureTitle` says it. */
export const failureWords = (s: Pick<Of, "messages">, thread: number, m: Member) =>
  m.retry || lostConnection(s, thread, m.name)
    ? i18n.t("chat:notice.connectionLost")
    : failureTitle(m.engine, m.activity);

function failedCardFor(all: Card[], messages: Message[], m: Member) {
  const last = lastFailure(messages, m.name);
  const mine = all.filter((c) => c.assignee === m.name);
  const going = leafCards(mine).filter((c) => c.status === "doing" && cardStanding(c) !== "handed");
  const card = last ? mine.find((c) => c.id === last.card) : going.length === 1 ? going[0] : undefined;
  if (!card || card.open?.kind === "problem") return undefined;
  if (["done", "dropped", "boss", "handed"].includes(cardStanding(card))) return undefined;
  return { card, last };
}

/** The task whose failed turn `member` is currently retrying in `thread`, if any. */
export function retryingCard(s: Of, thread: number, member: string): number | undefined {
  if (!isRetrying(s, thread, member)) return undefined;
  const entry = s.retrying?.[liveKey(thread, member)];
  const all = s.cards[thread] ?? [];
  if (entry?.cardId != null) {
    const explicit = all.find((c) => c.id === entry.cardId);
    if (explicit && !["done", "dropped", "boss", "handed"].includes(cardStanding(explicit))) return explicit.id;
  }
  const m = (s.members[thread] ?? []).find((x) => x.name === member);
  return m ? failedCardFor(all, s.messages?.[thread] ?? [], m)?.card.id : undefined;
}

/** The tasks of a thread whose last turn failed. One that waits for the boss, is handed in or has a reported problem
 *  says that instead. Where nothing tells which of several tasks the turn was at, none is named. */
export function failedTasks({ members, cards, messages, retrying }: Of, thread: number): FailedTask[] {
  const all = cards[thread] ?? [];
  return (members[thread] ?? []).flatMap((m) => {
    if (m.status !== "error" || isRetrying({ members, retrying }, thread, m.name)) return [];
    const found = failedCardFor(all, messages?.[thread] ?? [], m);
    if (!found) return [];
    return [
      {
        card: found.card.id,
        member: m.name,
        engine: m.engine,
        error: m.activity,
        run: found.last?.run,
        at: found.last?.at,
        retry: m.retry ?? null,
        tries: found.last?.tries ?? null,
      },
    ];
  });
}

/** Runs a member's failed turn again, keeping the shared "Trying again" state until the new turn starts or ends. */
export const retryTurn = (
  thread: number,
  member: string,
  opts?: { messageId?: number; runId?: number; cardId?: number },
) => actions.retryMember(thread, member, opts);

/** Opens the chat at the failure of `member`, where Retry is. Its thread may not have been read before. */
export async function goToFailure(thread: number, member: string) {
  if (!(await goTo(thread))) return;
  const message = lastFailure(getState().messages[thread] ?? [], member)?.message;
  if (message !== undefined) await jumpToMessage(thread, message, true);
}
