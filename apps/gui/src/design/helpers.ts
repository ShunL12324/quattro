// Non-component helpers of the design system: access to the drawing libraries on window,
// icon motion, avatar forms, stages, group marks.
import { useMemo } from "react";

import i18n from "../i18n";
import { type Member } from "../lib/api";
import { useStore } from "../lib/store";
import { projectOf } from "../lib/threads";
import { figureFor } from "./figures";

export type Lib = { [k: string]: (...a: never[]) => string } & Record<string, unknown>;
export const lib = (name: string) => (window as unknown as Record<string, Lib>)[name];

export type Avatars = {
  assign: (id: string, o: { lead?: boolean; taken?: string[] }) => { form: string };
  portrait: (form: string) => string;
};
export const avatars = () => lib("QAvatars") as unknown as Avatars;

export function iconMotion(svg: Element | null | undefined, on: boolean) {
  if (svg) (lib("Q").iconMotion as unknown as ((el: Element, active: boolean) => void) | undefined)?.(svg, on);
}

/** Stable, team-unique figures: assigned in join order, the lead always gets its own. */
type Seat = Pick<Member, "id" | "group_id" | "name" | "is_lead">;

export function formsFor(members: Seat[]): Record<string, string> {
  const out: Record<string, string> = {};
  const taken: string[] = [];
  for (const m of [...members].sort((a, b) => a.id - b.id)) {
    const form = figureFor(`${m.group_id}:${m.name}`, { lead: m.is_lead, taken });
    taken.push(form);
    out[m.name] = form;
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
export function useForms(members: Pick<Member, "id" | "group_id" | "name" | "is_lead">[]): Record<string, string> {
  // a project's threads have the same people in them, with the same faces
  const team = useStore((s) => {
    const g = s.groups.find((x) => x.id === members[0]?.group_id);
    return g ? projectOf(g) : members[0]?.group_id;
  });
  const key = JSON.stringify(members.map((m) => [m.id, team, m.name, m.is_lead]));
  return useMemo(() => {
    const seats = JSON.parse(key) as [number, number, string, boolean][];
    return formsFor(seats.map(([id, group_id, name, is_lead]) => ({ id, group_id, name, is_lead })));
  }, [key]);
}
