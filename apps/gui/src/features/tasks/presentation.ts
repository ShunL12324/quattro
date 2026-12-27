// Pure presentation decisions for a task page: hold precedence, structured facts, and status tone.
import { type Card, type Message } from "../../lib/api";
import { stageOf } from "../../lib/cards";
import { runError } from "../../lib/format";
import { SHOW_TASK_FACTS, type TaskCheckpoint, type TaskResultFact } from "./facts";
import { relatedText } from "./stage";

interface FailedTurn {
  member: string;
  error: string;
  run: number | undefined;
  at: string;
}

type OpenHold = NonNullable<Card["open"]>;

export interface TaskPresentation {
  done: boolean;
  dropped: boolean;
  waiting: number[];
  askHold: Message | undefined;
  shownResult: TaskResultFact | null;
  resultFirst: boolean;
  openHold: OpenHold | undefined;
  failedTurn: FailedTurn | undefined;
  shownOutcome: string | null;
  shownCheckpoints: TaskCheckpoint[] | undefined;
  hasFacts: boolean;
  hasHolds: boolean;
  flag: "blocked" | "needs" | undefined;
  openKind: NonNullable<Card["open"]>["kind"] | undefined;
  tone: "bad" | "warn" | "good" | "doing" | "";
}

function findFailedTurn(card: Card, messages: Message[]): FailedTurn | undefined {
  if (card.status === "done" || !card.flags.includes("blocked") || card.open) return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.kind !== "system" || m.meta?.code !== "turn_failed") continue;
    const params = m.meta.params as
      { member?: string; error?: string; run?: number; card?: { id?: number } | null } | undefined;
    if (params?.card?.id !== card.id) continue;
    return {
      member: params.member || card.assignee || "",
      error: typeof params.error === "string" ? runError(params.error) : "",
      run: typeof params.run === "number" ? params.run : undefined,
      at: m.created_at,
    };
  }
  return undefined;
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

function taskFlag(card: Card, done: boolean): "blocked" | "needs" | undefined {
  if (done) return undefined;
  if (card.flags.includes("blocked")) return "blocked";
  return card.flags.includes("needs") ? "needs" : undefined;
}

function taskTone(
  card: Card,
  done: boolean,
  dropped: boolean,
  flag: "blocked" | "needs" | undefined,
  openKind: NonNullable<Card["open"]>["kind"] | undefined,
): TaskPresentation["tone"] {
  if (flag === "blocked" || openKind === "problem") return "bad";
  if (flag === "needs" || openKind === "question") return "warn";
  if (done && !dropped) return "good";
  return !openKind && card.status === "doing" ? "doing" : "";
}

export function taskPresentation(card: Card, messages: Message[], asks: Message[]): TaskPresentation {
  const done = card.status === "done";
  const dropped = stageOf(card) === "dropped";
  const waiting = done ? [] : (card.waiting_on ?? []);

  // Why the task stands still: open boss question, open report (problem / question / sent back / finished),
  // or a failed turn that left it blocked.
  const askHold = findAskHold(card, messages, asks);
  const shownResult = SHOW_TASK_FACTS.result && card.result?.text?.trim() ? card.result : null;
  // what came of it is read first once there is nothing left to do but to check it
  const resultFirst = done || card.open?.kind === "finished";
  const openHold = findOpenHold(card, messages, askHold, shownResult);
  const failedTurn = findFailedTurn(card, messages);

  const shownOutcome = SHOW_TASK_FACTS.outcome && card.outcome?.trim() ? card.outcome.trim() : null;
  const shownCheckpoints = SHOW_TASK_FACTS.checkpoints && card.checkpoints?.length ? card.checkpoints : undefined;
  const hasFacts = !!(shownResult || shownOutcome || shownCheckpoints);
  const hasHolds = !!(askHold || openHold || failedTurn || waiting.length > 0);

  // one word for how it stands, matching the board row
  const flag = taskFlag(card, done);
  const openKind = !done && !flag ? card.open?.kind : undefined;
  const tone = taskTone(card, done, dropped, flag, openKind);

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
