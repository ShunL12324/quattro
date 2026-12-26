// Who stands where on the office floor: a desk group for each thread in progress, the people at their desks there, the
// Lead at their own while they sit at no thread's, and whoever is free on the sofas.
import { type Group, type Member } from "../../../lib/api";
import { projectOf, type Seen, type Standing, standingOf as threadStanding } from "../../../lib/threads";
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
  /** So many of them come before the Lead's own desk: those that need the boss, and the failed ones. */
  ahead: number;
  people: Person[];
  /** How many are on the sofas: not the Lead at their own desk, nor who is still at the desk of their last turn. */
  free: number;
}

const URGENCY: Standing[] = ["asks", "quiet", "failed", "stopped", "working", "waits", "idle", "done"];
const AHEAD: Standing[] = ["asks", "quiet", "failed"];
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
function standingOf(g: Group, seen: Seen): Standing {
  if (g.work && g.project !== undefined) return threadStanding(g, seen);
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

/** `threads`: as from `floorThreads`. `here`: the open thread, which always has its desks, empty ones once it is closed. */
export function bandOf(
  threads: Group[],
  members: Record<number, Member[]>,
  forms: Record<string, string>,
  now: number,
  here: number | null,
  seen: Seen,
): Band {
  const main = threads.find((g) => g.project === undefined);
  const team = (main && members[main.id]) ?? [];
  const lead = team.find((m) => m.is_lead);
  const open = threads.filter((g) => !g.closed_at);
  const people: Person[] = [];
  const at = new Set<number>();
  const named = new Map(threads.map((g) => [g.id, new Map(members[g.id]?.map((m) => [m.name, m]))]));
  for (const one of team) {
    const seats = open
      .flatMap((g) => {
        const m = named.get(g.id)!.get(one.name);
        return m ? [{ thread: g.id, m, does: doesOf(m) }] : [];
      })
      .sort((a, b) => a.thread - b.thread);
    // (what the Lead does in main, they do at a desk of their own, which is there while they sit at no thread's)
    const leads = one === lead;
    const busy = seats.filter((s) => s.does !== "free" && !(leads && s.thread === main!.id));
    const who = { figure: forms[one.name], ...(leads && { lead: true }) };
    if (!busy.length) {
      // after a turn they stay at their desk for a while: at the one of the last turn
      const does = leads ? doesOf(one) : "free";
      const last = seats
        .filter((s) => (leads || s.thread !== main!.id) && s.m.last_turn_at && atThread(s.m, now))
        .sort((a, b) => Date.parse(b.m.last_turn_at!) - Date.parse(a.m.last_turn_at!))[0];
      const stays = does === "free" && last && last.thread !== main!.id ? last.thread : null;
      people.push({ ...who, name: one.name, at: stays === null ? null : String(stays), does });
      if (stays !== null) at.add(stays);
    }
    busy.forEach((s, i) => {
      people.push({ ...who, name: i ? another(one.name, s.thread) : one.name, at: String(s.thread), does: s.does });
      at.add(s.thread);
    });
  }
  const groups = threads
    .map((g) => ({ g, standing: standingOf(g, seen) }))
    .filter(({ g, standing }) => (g === main ? at.has(g.id) : g.id === here || at.has(g.id) || standing !== "idle"))
    .sort(
      (a, b) =>
        URGENCY.indexOf(a.standing) - URGENCY.indexOf(b.standing) ||
        Date.parse(b.g.created_at) - Date.parse(a.g.created_at) ||
        b.g.id - a.g.id,
    )
    .map(({ g, standing }): DeskGroup => ({ id: g.id, standing }));
  const ahead = groups.filter((g) => AHEAD.includes(g.standing)).length;
  return { groups, ahead, people, free: people.filter((p) => p.at === null && !p.lead).length };
}

/** The project's main, its threads that are in progress, and the open one, whatever it is. */
export const floorThreads = (groups: Group[], project: number, here: number | null) =>
  groups.filter((g) => projectOf(g) === project && !g.draft && (!g.closed_at || g.id === here));

/** Reads the floor from the store, as text: the same one while members only go from step to step. */
export function bandReader(project: number, forms: Record<string, string>, here: number | null, now: number) {
  type Read = { groups: Group[]; members: Record<number, Member[]>; seen: Seen };
  let last: (Read & { text: string }) | undefined;
  return (s: Read) => {
    if (last?.groups !== s.groups || last.members !== s.members || last.seen !== s.seen)
      last = {
        groups: s.groups,
        members: s.members,
        seen: s.seen,
        text: JSON.stringify(bandOf(floorThreads(s.groups, project, here), s.members, forms, now, here, s.seen)),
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
  ahead: number;
}
export function hold(band: Band, held: Held | null): Band {
  if (!held) return band;
  const rest = band.groups.filter((g) => g.id !== held.id);
  const groups = [...rest, { id: held.id, standing: "idle" as const }];
  const place = (id: number) => (held.order.includes(id) ? held.order.indexOf(id) : held.order.length);
  return { ...band, groups: groups.sort((a, b) => place(a.id) - place(b.id)), ahead: held.ahead };
}
