// Pure presentation decisions for an unfolded task: hold precedence, structured facts, and status tone.
import { type Card, type Message } from "../../lib/api";
import { type CardStanding, cardStanding, stageOf } from "../../lib/cards";
import { type FailedTask } from "../../lib/failed";
import { SHOW_TASK_FACTS, type TaskCheckpoint, type TaskResultFact } from "./facts";
import { relatedText } from "./stage";

type OpenHold = NonNullable<Card["open"]>;

export interface TaskPresentation {
  done: boolean;
  dropped: boolean;
  waiting: number[];
  askHold: Message | undefined;
  shownResult: TaskResultFact | null;
  resultFirst: boolean;
  openHold: OpenHold | undefined;
  failedTurn: FailedTask | undefined;
  shownOutcome: string | null;
  shownCheckpoints: TaskCheckpoint[] | undefined;
  hasFacts: boolean;
  hasHolds: boolean;
  flag: "failed" | "blocked" | "needs" | undefined;
  openKind: NonNullable<Card["open"]>["kind"] | undefined;
  tone: "bad" | "warn" | "good" | "doing" | "";
}

function findAskHold(card: Card, messages: Message[], asks: Message[]): Message | undefined {
  if (card.status === "done") return undefined;
  if (card.asks != null) {
    return asks.find((m) => m.id === card.asks) ?? messages.find((m) => m.id === card.asks);
  }
  if (card.flags.includes("needs")) {
    return asks.find((m) => m.sender === card.assignee) ?? (asks.length === 1 ? asks[0] : undefined);
  }
  return undefined;
}

function findOpenHold(
  card: Card,
  messages: Message[],
  askHold: Message | undefined,
  shownResult: TaskResultFact | null,
): OpenHold | undefined {
  if (card.status === "done" || !card.open) return undefined;
  if (askHold && card.open.message === askHold.id) return undefined;
  // (what was handed in stands under Result)
  if (shownResult && card.open.message === shownResult.message) return undefined;
  const msg = messages.find((m) => m.id === card.open!.message);
  const text = card.open.text || (msg ? relatedText(msg) : "");
  return { ...card.open, text };
}

function taskFlag(card: Card, how: CardStanding, failed: boolean): TaskPresentation["flag"] {
  if (failed) return "failed";
  if (how === "boss") return "needs";
  return how === "stuck" && card.flags.includes("blocked") ? "blocked" : undefined;
}

const TONES: Record<CardStanding, TaskPresentation["tone"]> = {
  ...{ done: "good", dropped: "", boss: "warn", stuck: "bad" },
  ...{ question: "warn", handed: "", doing: "doing", todo: "" },
};

function taskTone(
  how: CardStanding,
  hardFailed: boolean,
  autoRetry: boolean,
  openKind: TaskPresentation["openKind"],
): TaskPresentation["tone"] {
  if (hardFailed) return "bad";
  // ("Sent back" and waiting for an automatic retry are said without a colour)
  if (autoRetry || openKind === "sent_back") return "";
  return TONES[how];
}

/** `failedTurn`: the failed turn that left the task standing (lib/failed.ts). */
export function taskPresentation(
  card: Card,
  messages: Message[],
  asks: Message[],
  failedTurn?: FailedTask,
): TaskPresentation {
  const done = card.status === "done";
  const dropped = stageOf(card) === "dropped";
  const waiting = done ? [] : (card.waiting_on ?? []);

  // Why the task stands still: open boss question, open report (problem / question / sent back / finished),
  // or a failed turn.
  const askHold = findAskHold(card, messages, asks);
  const shownResult = SHOW_TASK_FACTS.result && card.result?.text?.trim() ? card.result : null;
  // what came of it is read first once there is nothing left to do but to check it
  const resultFirst = done || card.open?.kind === "finished";
  const openHold = findOpenHold(card, messages, askHold, shownResult);

  const shownOutcome = SHOW_TASK_FACTS.outcome && card.outcome?.trim() ? card.outcome.trim() : null;
  const shownCheckpoints = SHOW_TASK_FACTS.checkpoints && card.checkpoints?.length ? card.checkpoints : undefined;
  const hasFacts = !!(shownResult || shownOutcome || shownCheckpoints);
  const hasHolds = !!(askHold || openHold || failedTurn || waiting.length > 0);

  // one word for how it stands, matching the board row
  const how = cardStanding(card);
  const hardFailed = !!failedTurn && !failedTurn.retry;
  const flag = taskFlag(card, how, hardFailed);
  const openKind = !done && !flag ? card.open?.kind : undefined;
  const tone = taskTone(how, hardFailed, !!failedTurn?.retry, openKind);

  return {
    done,
    dropped,
    waiting,
    askHold,
    shownResult,
    resultFirst,
    openHold,
    failedTurn,
    shownOutcome,
    shownCheckpoints,
    hasFacts,
    hasHolds,
    flag,
    openKind,
    tone,
  };
}
