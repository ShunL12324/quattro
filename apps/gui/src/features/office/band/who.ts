// Who stands where on the office floor: a desk group for each thread in progress, the people at their desks there, the
// Lead at their own, and whoever is free on the sofas.
import { type Group, type Member } from "../../../lib/api";
import { projectOf, type Standing, standingOf as threadStanding } from "../../../lib/threads";
import { currentAction } from "../../runs/format";
import { atThread, doing } from "../seats";
import { type Does, type Person, type State } from "./floor";

export interface DeskGroup {
  id: number;
  standing: Standing;
}
export interface Band {
  /** The most urgent first; among equals the newest thread first, so a message moves nobody. */
  groups: DeskGroup[];
  people: Person[];
  /** How many are on the sofas. */
  free: number;
}

const URGENCY: Standing[] = ["asks", "quiet", "failed", "stopped", "working", "waits", "idle", "done"];
export const FLOOR_STATE: Record<Standing, State> = {
  asks: "ask",
  quiet: "ask",
  failed: "failed",
  stopped: "still",
  working: "work",
  waits: "still",
  idle: "still",
  done: "still",
};

/** A thread stands as in the list and the panel; a talk without a task by who is at work there. */
function standingOf(g: Group): Standing {
  if (g.work && g.project !== undefined) return threadStanding(g);
  if (g.waiting) return "asks";
  return g.at_work?.length ? "working" : g.waited_for?.length ? "waits" : "idle";
}

function doesOf(m: Member): Does {
  const now = doing(m);
  if (now !== "work") return now;
  const kind = currentAction(m)?.kind;
  return kind === "read" || kind === "search" || kind === "web" ? "read" : kind === "run" ? "watch" : "type";
}

/** Somebody at work in several threads sits in each of them; the floor knows them by these names. */
const another = (name: string, thread: number) => `${name}\n${thread}`;
export const nameOf = (person: string) => person.split("\n")[0];

/** `threads`: the project's main and its open threads. `here`: the open thread, which always has its desks. */
export function bandOf(
  threads: Group[],
  members: Record<number, Member[]>,
  forms: Record<string, string>,
  now: number,
  here: number | null,
): Band {
  const main = threads.find((g) => g.project === undefined);
  const team = (main && members[main.id]) ?? [];
  const lead = team.find((m) => m.is_lead);
  const people: Person[] = [];
  const at = new Set<number>();
  const named = new Map(threads.map((g) => [g.id, new Map(members[g.id]?.map((m) => [m.name, m]))]));
  for (const one of team) {
    const seats = threads
      .flatMap((g) => {
        const m = named.get(g.id)!.get(one.name);
        return m ? [{ thread: g.id, m, does: doesOf(m) }] : [];
      })
      // (the Lead has a desk of their own for what happens in main)
      .filter((s) => !(one === lead && s.thread === main!.id))
      .sort((a, b) => a.thread - b.thread);
    const busy = seats.filter((s) => s.does !== "free");
    const figure = forms[one.name];
    if (one === lead) people.push({ name: one.name, figure, at: null, does: doesOf(one), lead: true });
    else if (!busy.length) {
      // after a turn they stay at their desk for a while: at the one of the last turn
      const stays = seats
        .filter((s) => s.thread !== main!.id && s.m.last_turn_at && atThread(s.m, now))
        .sort((a, b) => Date.parse(b.m.last_turn_at!) - Date.parse(a.m.last_turn_at!))[0];
      people.push({ name: one.name, figure, at: stays ? String(stays.thread) : null, does: "free" });
      if (stays) at.add(stays.thread);
    }
    busy.forEach((s, i) => {
      const name = i || one === lead ? another(one.name, s.thread) : one.name;
      people.push({ name, figure, at: String(s.thread), does: s.does });
      at.add(s.thread);
    });
  }
  const groups = threads
    .map((g) => ({ g, standing: standingOf(g) }))
    .filter(({ g, standing }) => (g === main ? at.has(g.id) : g.id === here || at.has(g.id) || standing !== "idle"))
    .sort(
      (a, b) =>
        URGENCY.indexOf(a.standing) - URGENCY.indexOf(b.standing) ||
        Date.parse(b.g.created_at) - Date.parse(a.g.created_at) ||
        b.g.id - a.g.id,
    )
    .map(({ g, standing }): DeskGroup => ({ id: g.id, standing }));
  return { groups, people, free: people.filter((p) => p.at === null && !p.lead).length };
}

/** The project's main and its threads that are in progress. */
export const floorThreads = (groups: Group[], project: number) =>
  groups.filter((g) => projectOf(g) === project && !g.closed_at && !g.draft);

/** Reads the floor from the store, as text: the same one while members only go from step to step. */
export function bandReader(project: number, forms: Record<string, string>, here: number | null, now: number) {
  let last: { groups: Group[]; members: Record<number, Member[]>; text: string } | undefined;
  return (s: { groups: Group[]; members: Record<number, Member[]> }) => {
    if (last?.groups !== s.groups || last.members !== s.members)
      last = {
        groups: s.groups,
        members: s.members,
        text: JSON.stringify(bandOf(floorThreads(s.groups, project), s.members, forms, now, here)),
      };
    return last.text;
  };
}

/** What was just answered on the floor stays where it is, neutral, for a moment. */
export interface Held {
  id: number;
  /** Who had asked. */
  name: string;
  /** The groups as they stood when it was answered. */
  order: number[];
}
export function hold(band: Band, held: Held | null): Band {
  if (!held) return band;
  const rest = band.groups.filter((g) => g.id !== held.id);
  const groups = [...rest, { id: held.id, standing: "idle" as const }];
  const place = (id: number) => (held.order.includes(id) ? held.order.indexOf(id) : held.order.length);
  return { ...band, groups: groups.sort((a, b) => place(a.id) - place(b.id)) };
}
