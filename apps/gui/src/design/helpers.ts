// Non-component helpers of the design system: access to the drawing libraries on window,
// icon motion, avatar forms, stages, group marks.
import i18n from "../i18n";
import { figureFor, headOf } from "./figures";

export type Lib = { [k: string]: (...a: never[]) => string } & Record<string, unknown>;
export const lib = (name: string) => (window as unknown as Record<string, Lib>)[name];

export interface Avatars {
  assign: (id: string, o: { lead?: boolean; taken?: string[] }) => { form: string };
  portrait: (form: string) => string;
  pulsePhase: (name: string) => number;
}
export const avatars = () => lib("QAvatars") as unknown as Avatars;

export function iconMotion(svg: Element | null | undefined, on: boolean) {
  if (svg) (lib("Q").iconMotion as unknown as ((el: Element, active: boolean) => void) | undefined)?.(svg, on);
}

export interface Seat {
  id: number;
  group_id: number;
  name: string;
  is_lead: boolean;
  figure?: string;
}

/** Everyone's figure: the one the daemon keeps. An older daemon keeps none, and a newer one may name
 *  one this app does not have: then the app chooses, in join order, without doubles while it can. */
export function formsFor(members: Seat[]): Record<string, string> {
  const kept = (m: Seat) => (m.figure && headOf(m.figure) ? m.figure : undefined);
  const taken = members.flatMap((m) => kept(m) ?? []);
  const out: Record<string, string> = {};
  for (const m of [...members].sort((a, b) => a.id - b.id)) {
    const own = kept(m);
    out[m.name] = own ?? figureFor(`${m.group_id}:${m.name}`, { lead: m.is_lead, taken });
    if (!own) taken.push(out[m.name]);
  }
  return out;
}

// ------------------------------------------------------------------ stages & flags
/** The stages in order, by the card status each one is (named through i18n: `common:stage.<status>`). */
export const STAGES = ["todo", "doing", "done"] as const;
/** A stage's name in the app's language. */
export const stageName = (stage: number) => i18n.t(`common:stage.${STAGES[Math.min(stage, STAGES.length - 1)]}`);

export const STATUS_STAGE: Record<string, number> = { todo: 0, doing: 1, done: 2 };
