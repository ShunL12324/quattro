// Heights of a task's words, known before they are drawn. The sizes are those of `flat-plan.css`.
import { measureMetaLines, readMetaFontMetrics, type TextWeight } from "./canvas-text";
import { stepHeading, stepText } from "./flat-plan-helpers";
import type { Job } from "./model";
import type { MapWords } from "./task-map";

interface TextStyle {
  size: number;
  line: number;
  weight: TextWeight;
  lines: number;
}

/** A browser may break a line a hair sooner than the measure says. */
const SLACK = 1;
/** Below every title, for the parts of letters that hang down. */
const HANG = 2;
/** Narrower than this, state and name stand in two lines. */
const META_ROOM = 170;

export function mapWords(uiSize: number, offCardAsk: string): MapWords {
  const metrics = readMetaFontMetrics(uiSize);
  const live: TextStyle = { size: uiSize + 1.5, line: uiSize + 6, weight: 600, lines: 3 };
  const next: TextStyle = { size: uiSize, line: uiSize + 4, weight: 500, lines: 4 };
  const done: TextStyle = { size: uiSize - 0.5, line: uiSize + 3, weight: 400, lines: 4 };
  const step: TextStyle = { size: uiSize - 0.5, line: uiSize + 4, weight: 400, lines: 4 };
  const answer = 2 + uiSize + 7;
  const height = (text: string, style: TextStyle, width: number) =>
    style.line * measureMetaLines(text, width - SLACK, style.lines, style.weight, { ...metrics, fontSize: style.size });

  const task = (job: Job, isLive: boolean, width: number) => {
    const title = stepHeading(job, offCardAsk);
    const own = HANG + height(title, isLive ? live : job.state === "done" ? done : next, width);
    if (!isLive) return own;
    const words = stepText(job, title);
    const below = words ? 3 + height(words, step, width) : job.state === "run" ? 3 + step.line : 0;
    const meta = 2 + (width < META_ROOM ? 2 : 1) * (metrics.fontSize + 4);
    return own + meta + below + (job.state === "ask" && job.askId !== null ? answer : 0);
  };
  return { task, fold: HANG + 2 * done.line, end: HANG + done.line };
}
