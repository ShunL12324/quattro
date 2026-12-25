// Who is where in a project: a room for each open thread with somebody in it or a question for the boss.
import { type Doing } from "../../design/figures";
import { type Group, type Member } from "../../lib/api";
import { doing } from "./seats";

export interface OfficeRoom {
  id: number;
  asks: boolean;
  people: { name: string; doing: Doing }[];
}

export interface Office {
  /** Those that wait for the boss first, then the newest thread first: a message moves no room. */
  rooms: OfficeRoom[];
  /** In no room at all. */
  free: string[];
  working: number;
  stuck: number;
}

/** `threads`: the project's main and its open threads. */
export function officeOf(threads: Group[], members: Record<number, Member[]>, now: number): Office {
  const rooms = threads
    .map((g): OfficeRoom => {
      const people = (members[g.id] ?? []).flatMap((m) => {
        const d = doing(m, now);
        return d ? [{ name: m.name, doing: d }] : [];
      });
      return { id: g.id, asks: !!g.waiting, people };
    })
    .filter((r) => r.asks || r.people.length > 0);
  // (main after the threads: what is not in one happens there)
  const main = threads.find((g) => g.project === undefined);
  const age = new Map(threads.map((g) => [g.id, g === main ? 0 : Date.parse(g.created_at)]));
  rooms.sort((a, b) => Number(b.asks) - Number(a.asks) || age.get(b.id)! - age.get(a.id)!);
  const here = new Set(rooms.flatMap((r) => r.people.map((p) => p.name)));
  const team = (main && members[main.id]) ?? [];
  const count = (d: Doing) =>
    new Set(rooms.flatMap((r) => r.people.filter((p) => p.doing === d).map((p) => p.name))).size;
  return {
    rooms,
    free: team.map((m) => m.name).filter((n) => !here.has(n)),
    working: count("work"),
    stuck: count("stuck"),
  };
}

/** How many rooms stand side by side where there is room for them. */
export const across = (rooms: number) => (rooms <= 1 ? 1 : rooms <= 6 ? 2 : 3);
