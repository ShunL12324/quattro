// Pure text, card, and screen-box helpers shared by space/names.ts.
import { shownName } from "../../lib/format";
import type { Standing } from "../../lib/threads";
import { type Box, clamp } from "./camera";
import { type Held, type Now as Doing, personKey } from "./model";
import { ease } from "./motion";
import { type Is, PAST, pointsOf, type Step } from "./plan";
import type { Block, Now, Person, Thread } from "./things";

export interface Card {
  title: string;
  lines: [text: string, kind?: string][];
  /** Where on the panel it is about: the card keeps to the other side. */
  y: number;
}

/** What the words say, in the boss's language. */
export interface Say {
  /** What everybody does now, by `personKey`. */
  doing: Record<string, Doing>;
  back: string;
  asks: string;
  blocked: string;
  handed: string;
  nobody: string;
  state(standing: Standing): string;
  /** So many of so many steps are finished. */
  count(done: number, total: number): string;
  /** The same for a thread seen from far. */
  far(done: number, total: number): string;
  /** The same with the word for them. */
  steps(done: number, total: number): string;
  /** So many more people are there. */
  more(n: number): string;
  past(n: number): string;
  /** So many other threads wait for the boss. */
  others(n: number): string;
  /** This thread waits for the boss. */
  calls(thread: string): string;
  /** What holds a thread up. */
  held(is: Held["is"]): string;
  waits(thread: string): string;
  holds(thread: string): string;
  shares(files: number, thread: string): string;
  /** What holds up the goal of a thread. */
  goal(step: string): string;
  /** The same where that step is blocked. */
  stuck(step: string): string;
}

export interface Label {
  el: HTMLElement;
  alpha: number;
  says: string;
  /** Which of the places for a name it has. */
  spot?: string;
}

/** `tail`: what stands after the text and is never cut. */
export type Bit = [tag: string, text: string, kind?: string, tail?: string];

/** Words in their lines: what they say, and the room they take. */
export interface Words {
  bits: Bit[];
  w: number;
  h: number;
  /** All of it is there, no word is missing. */
  whole: boolean;
}

/** What holds a thread up: in a word, and with its reason. */
export interface Call {
  word: string;
  says: string;
  text: string;
  is: Is | "";
}

/** Points of a task in the card at most. */
const POINTS = 7;

/** What the boss has to know of now: it is in words at the edge of the picture. */
export const NOW: Is[] = ["ask", "bad", "run", "handed"];

/** What is said of a step under its name: who does what there, or what it needs. */
export function saidOf(s: Step, thread: number, say: Say): Bit[] {
  if (!NOW.includes(s.is)) return s.who && s.id !== PAST ? [["span", shownName(s.who)]] : [];
  const who = s.who ? shownName(s.who) : "";
  if (s.is === "run") {
    const does = say.doing[personKey(thread, s.who)]?.words;
    return [["span", who ? (does ? `${who}: ${does}` : who) : say.nobody]];
  }
  const call = callOf(s, say);
  const why: Bit[] = s.says && s.says !== s.title ? [["span", s.says]] : [];
  return [["span", who ? `${who} · ${call}` : call, s.is], ...why];
}

export function heldOf({ is, says }: Held, say: Say): Call {
  const word = say.held(is);
  return {
    word,
    says,
    text: says ? `${word}: ${says}` : word,
    is: is === "ask" ? "ask" : is === "waits" || is === "handed" ? "" : "bad",
  };
}

/** How far a thread is and who is there; not how it stands where what holds it up says the same word. */
export const sayOnce = (far: string, who: string, held: Call | null) =>
  [far === held?.word ? "" : far, who].filter(Boolean).join(" · ");

const callOf = (s: Step, say: Say) => ({ ask: say.asks, bad: say.blocked, handed: say.handed })[s.is as "ask"] ?? "";

export const titleOf = (s: Step, say: Say) => (s.id === PAST ? say.past(Number(s.says)) : s.title);

/** Its name, and how many of its points are done while somebody is at it. */
export function nameOf(s: Step, say: Say): Bit {
  const points = pointsOf(s);
  return ["b", titleOf(s, say), undefined, points && say.far(points.done, points.total).replace(/ /g, "\u00a0")];
}

/** What the task itself says: what came of it, or what is to come and the points on the way there. */
export function toldOf({ outcome, checkpoints = [], result }: Step): Card["lines"] {
  if (result) return [[result]];
  // (of many, those around the first that is open)
  const from = clamp(checkpoints.findIndex((p) => !p.done) - 2, 0, Math.max(0, checkpoints.length - POINTS));
  return [
    ...(outcome ? [[outcome, "outcome"] as [string, string]] : []),
    ...checkpoints
      .slice(from, from + POINTS)
      .map(({ text, done }): [string, string] => [text, done ? "point done" : "point"]),
  ];
}

export const spokenOf = (s: Step, say: Say) =>
  [titleOf(s, say), s.who && shownName(s.who), nameOf(s, say)[3], callOf(s, say), s.id === PAST ? "" : s.says]
    .filter(Boolean)
    .join(", ");

export function show(l: Label, alpha: number) {
  ease(l, "alpha", alpha, alpha ? 0.09 : 0.05);
  l.el.style.opacity = l.alpha.toFixed(3);
  l.el.style.visibility = l.alpha > 0.01 ? "" : "hidden";
  l.el.style.pointerEvents = alpha > 0.3 ? "" : "none";
}

/** The screen's box around the stone of a step, with the piece that has come off a broken one. */
export function stoneBox({ h, job, look, k, x, z }: Block, n: Now): Box {
  const to = (x: number, y: number, z: number) => n.eye.at(h.x + h.k * x, h.k * y, h.z + h.k * z);
  const [w, d] = [53 * k, 30 * k];
  return [...to(x - w, look.top, z - d), ...to(x + w + (job.is === "bad" ? 16 * k : 0), 0, z + d)];
}

/** While all threads are in view: they stand at their step or beside the map, with their name under them. */
export const named = ({ h, shown = 1 }: Person) =>
  (h.called ?? 0) > 0.5 || (!!h.to.row?.named && (h.flat ?? 0) > 0.5 && shown > 0.5);

export const corners = ([a, b, c, d]: Box): [number, number][] => [
  [a, b],
  [c, d],
];

/** The screen's box around somebody. */
export function headBox({ at, size, tall = size }: Person, n: Now): Box {
  const [x, y] = n.eye.at(...at!);
  const u = tall * Math.exp(n.view.s);
  return [x - 0.4 * u, y - u, x + 0.4 * u, y];
}

export function cardForJob(o: Block, eye: Now["eye"], missing: boolean, say: Say, told: Card["lines"]): Card {
  const [, y] = eye.at(o.h.x + o.h.k * o.x, 0, o.h.z + o.h.k * o.z);
  const said = missing ? saidOf(o.job, o.h.id, say).map(([, t, is]): Card["lines"][number] => [t, is]) : [];
  return { title: titleOf(o.job, say), lines: [...said, ...told], y };
}

export function cardForPerson(
  o: Person,
  eye: Now["eye"],
  say: Say,
  cut: Set<number>,
  untold: Set<string>,
): Card | undefined {
  // (what they do is read at their step, but not its points)
  const job = o.step === null ? undefined : o.h.plot.steps.get(o.step)?.job;
  const does = say.doing[o.key]?.words;
  const more = job ? toldOf(job) : [];
  const clipped = job ? cut.has(job.id) : untold.has(o.key);
  if (!o.at || (!clipped && !more.length)) return;
  const lines: Card["lines"] = [[job?.title ?? "", "task"], [clipped ? (does ?? "") : ""], ...more];
  return { title: shownName(o.name), lines, y: eye.at(...o.at)[1] };
}

export function cardForThread(o: Thread, eye: Now["eye"], because: (h: Thread) => string, say: Say): Card {
  const { zone, plot } = o;
  const who = zone.people.map(({ one }) => shownName(one.name)).join(", ");
  const held = zone.held && heldOf(zone.held, say);
  return {
    title: zone.name,
    lines: [
      [plot.route.goal ? say.count(plot.route.done, plot.route.total) : ""],
      [held?.text ?? "", held?.is],
      [who],
      [because(o)],
    ],
    y: eye.at(o.x, 0, o.z)[1],
  };
}
