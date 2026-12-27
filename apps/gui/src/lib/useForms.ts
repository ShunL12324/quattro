// Memoized avatar forms for a team: keeps object identity stable across member status/activity ticks.
import { useMemo } from "react";

import { formsFor, type Seat } from "../design/helpers";
import { useStore } from "./store";
import { projectOf } from "./threads";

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
