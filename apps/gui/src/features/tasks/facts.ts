// Pure helpers for the task facts (outcome, checkpoints, result) the daemon reads out of a task.
import type { Card } from "../../lib/api";

export type TaskCheckpoint = NonNullable<Card["checkpoints"]>[number];
export type TaskResultFact = NonNullable<Card["result"]>;

/** Independent visibility switches for the three parts. */
export const SHOW_TASK_FACTS = {
  result: true,
  outcome: true,
  checkpoints: true,
} as const;

const FENCE_OPEN = /^\s*(`{3,}|~{3,})/;
const OUTCOME_LINE = /^\s*outcome\s*:\s*(.+?)\s*$/i;
const CHECKPOINT_LINE = /^\s*[-*+] \[([ xX])\][ \t]+(.+?)\s*$/;

function isFenceClose(line: string, fenceChar: string, fenceLen: number): boolean {
  const trimmed = line.trim();
  return trimmed.length >= fenceLen && [...trimmed].every((ch) => ch === fenceChar);
}

function buildCheckCounts(checkpoints: readonly TaskCheckpoint[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const cp of checkpoints) {
    const key = `${cp.done ? "1" : "0"}:${cp.text.trim()}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function consumeCheckpoint(line: string, checkCounts: Map<string, number>): boolean {
  if (checkCounts.size === 0) return false;
  const cm = CHECKPOINT_LINE.exec(line);
  if (!cm) return false;
  const done = cm[1] === "x" || cm[1] === "X";
  const key = `${done ? "1" : "0"}:${cm[2].trim()}`;
  const n = checkCounts.get(key) ?? 0;
  if (n <= 0) return false;
  checkCounts.set(key, n - 1);
  return true;
}

/**
 * Hides an `Outcome:` line or `- [ ]` / `- [x]` lines from the displayed description ONLY when the exact
 * same text is already shown in the structured facts above. Fenced code blocks are never touched.
 * The inline editor always receives the full raw `card.body`.
 */
export function stripShownFacts(
  body: string,
  shown: { outcome?: string | null; checkpoints?: readonly TaskCheckpoint[] },
): string {
  const outcome = shown.outcome?.trim() || "";
  const checkpoints = shown.checkpoints ?? [];
  if (!body || (!outcome && checkpoints.length === 0)) return body;

  const checkCounts = buildCheckCounts(checkpoints);
  const lines = body.split(/\r?\n/);
  const kept: string[] = [];
  let fenceChar = "";
  let fenceLen = 0;
  let sawOutcome = false;
  let stripped = false;

  for (const line of lines) {
    if (fenceChar) {
      kept.push(line);
      if (isFenceClose(line, fenceChar, fenceLen)) {
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }

    const fence = FENCE_OPEN.exec(line);
    if (fence) {
      fenceChar = fence[1][0];
      fenceLen = fence[1].length;
      kept.push(line);
      continue;
    }

    if (!sawOutcome) {
      const m = OUTCOME_LINE.exec(line.replace(/\*\*/g, ""));
      if (m) {
        sawOutcome = true;
        if (outcome && m[1].trim() === outcome) {
          stripped = true;
          continue;
        }
      }
    }

    if (consumeCheckpoint(line, checkCounts)) {
      stripped = true;
      continue;
    }

    kept.push(line);
  }

  if (!stripped) return body;
  return kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
