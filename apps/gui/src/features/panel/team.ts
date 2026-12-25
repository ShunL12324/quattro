// What each member of a project does, wherever in it that is.
import { type Doing } from "../../design/figures";
import { type Member } from "../../lib/api";
import { doing } from "../office/seats";

export interface Seat {
  name: string;
  thread: number;
}
export type Team = Record<Exclude<Doing, "free">, Seat[]> & { free: string[] };

/** `threads`: the project's main chat first, then its open threads. Somebody who works in two threads stands there
 *  once, with what they began last; the main chat says who is on the team. */
export function teamOf(threads: number[], members: Record<number, Member[]>): Team {
  const all = threads.flatMap((id) => (members[id] ?? []).map((m) => ({ m, id, doing: doing(m) })));
  const of = (what: Doing) => {
    const seats = new Map<string, Seat & { since: string }>();
    for (const { m, id } of all.filter((x) => x.doing === what)) {
      const since = (what === "work" ? m.action?.since : m.waiting?.since) ?? "";
      const known = seats.get(m.name);
      if (!known || since > known.since) seats.set(m.name, { name: m.name, thread: id, since });
    }
    return [...seats.values()].map(({ name, thread }) => ({ name, thread }));
  };
  const team = { ask: of("ask"), stuck: of("stuck"), work: of("work"), wait: of("wait") };
  const busy = new Set(Object.values(team).flatMap((l) => l.map((x) => x.name)));
  return { ...team, free: (members[threads[0]] ?? []).map((m) => m.name).filter((n) => !busy.has(n)) };
}
