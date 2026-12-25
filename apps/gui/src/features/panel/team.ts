// What each member of a project does, wherever in it that is.
import { type Doing } from "../../design/figures";
import { type Member } from "../../lib/api";
import { doing } from "../office/seats";

export interface Seat {
  name: string;
  thread: number;
  /** In how many other threads they do something or wait. */
  more: number;
}
export type Team = Record<Exclude<Doing, "free">, Seat[]> & { free: string[] };

/** `threads`: the project's main chat first, then its open threads. Everybody stands there once: where they are
 *  busy in several threads, with the most urgent of it, and of two alike with what began last; the main chat says who is on the team. */
export function teamOf(threads: number[], members: Record<number, Member[]>): Team {
  const all = threads.flatMap((id) => (members[id] ?? []).map((m) => ({ m, id, doing: doing(m) })));
  const taken = new Set<string>();
  const of = (what: Doing) => {
    const seats = new Map<string, Omit<Seat, "more"> & { since: string }>();
    for (const { m, id } of all.filter((x) => x.doing === what && !taken.has(x.m.name))) {
      const since = (what === "work" ? m.action?.since : m.waiting?.since) ?? "";
      const known = seats.get(m.name);
      if (!known || since > known.since) seats.set(m.name, { name: m.name, thread: id, since });
    }
    for (const name of seats.keys()) taken.add(name);
    return [...seats.values()].map(({ name, thread }) => ({
      name,
      thread,
      more: all.filter((x) => x.m.name === name && x.doing !== "free").length - 1,
    }));
  };
  // (the order is the rule: the boss's part first)
  const team = { ask: of("ask"), stuck: of("stuck"), work: of("work"), wait: of("wait") };
  return { ...team, free: (members[threads[0]] ?? []).map((m) => m.name).filter((n) => !taken.has(n)) };
}
