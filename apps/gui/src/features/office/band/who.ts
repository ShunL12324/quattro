// Who does what on the office floor: the threads in progress with those who work in them, and everybody else.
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
  people: Person[];
}

export const WORKS: Does[] = ["type", "read", "watch", "talk"];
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

/** Everybody has one desk: whoever does several things is seen at the first of these. */
const FIRST: Does[] = ["ask", "talk", "type", "watch", "read", "stuck", "wait"];
const rank = (does: Does) => (WORKS.includes(does) ? 1 : FIRST.indexOf(does));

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
    // (what the Lead does in main is no thread's)
    const leads = one === lead;
    const [busy] = seats
      .filter((s) => s.does !== "free" && !(leads && s.thread === main!.id))
      .sort((a, b) => Number(b.thread === here) - Number(a.thread === here) || rank(a.does) - rank(b.does));
    const does = busy?.does ?? (leads ? doesOf(one) : "free");
    // (after a turn they stay with that thread for a while)
    const [last] = seats
      .filter((s) => (leads || s.thread !== main!.id) && s.m.last_turn_at && atThread(s.m, now))
      .sort((a, b) => Date.parse(b.m.last_turn_at!) - Date.parse(a.m.last_turn_at!));
    const thread = busy?.thread ?? (does === "free" && last?.thread !== main!.id ? last?.thread : undefined);
    if (thread !== undefined) at.add(thread);
    people.push({
      name: one.name,
      figure: forms[one.name],
      at: thread === undefined ? null : String(thread),
      does,
      ...(leads && { lead: true }),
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
  return { groups, people };
}

/** The floor in numbers: all of it, or one thread. */
export function sumOf({ groups, people }: Band, thread: number | null = null) {
  const count = (...does: Does[]) =>
    people.filter((p) => does.includes(p.does) && (thread === null || p.at === String(thread))).length;
  return {
    working: count(...WORKS),
    waiting: count("wait"),
    stuck: count("stuck"),
    free: count("free"),
    asks: groups.filter((g) => g.standing === "asks" && (thread === null || g.id === thread)).length,
  };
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
}
export function hold(band: Band, held: Held | null): Band {
  if (!held) return band;
  const rest = band.groups.filter((g) => g.id !== held.id);
  const groups = [...rest, { id: held.id, standing: "idle" as const }];
  const place = (id: number) => (held.order.includes(id) ? held.order.indexOf(id) : held.order.length);
  return { ...band, groups: groups.sort((a, b) => place(a.id) - place(b.id)) };
}
