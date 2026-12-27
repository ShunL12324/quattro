// Non-component helpers of the design system: access to the drawing libraries on window,
// icon motion, avatar forms, stages, group marks.
import { useMemo } from "react";

import i18n from "../i18n";
import { type Member } from "../lib/api";
import { useStore } from "../lib/store";
import { projectOf } from "../lib/threads";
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

type Seat = Pick<Member, "id" | "group_id" | "name" | "is_lead" | "figure">;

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

/** Group mark: two letters on a small tile. */
export const groupMark = (name: string) => {
  const parts = name
    .trim()
    .split(/[-_\s.]+/)
    .filter(Boolean);
  const s =
    parts.length > 1 ? ([...parts[0]][0] ?? "") + ([...parts[1]][0] ?? "") : [...name.trim()].slice(0, 2).join("");
  return s.toUpperCase();
};

/**
 * Portraits for a team, the same object for as long as the team is the same people: a member's
 * status or activity changing (every step it takes) must not re-render everything that draws faces.
 */
export function useForms(members: Seat[]): Record<string, string> {
  // a project's threads have the same people in them, with the same faces
  const team = useStore((s) => {
    const g = s.groups.find((x) => x.id === members[0]?.group_id);
    return g ? projectOf(g) : members[0]?.group_id;
  });
  const key = JSON.stringify(
    members.map((m): Seat => ({ id: m.id, group_id: team, name: m.name, is_lead: m.is_lead, figure: m.figure })),
  );
  return useMemo(() => formsFor(JSON.parse(key) as Seat[]), [key]);
}
