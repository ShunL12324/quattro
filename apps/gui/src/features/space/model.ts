// What the space shows, read from the store: the threads in progress, the tasks and the people in them, and which
// threads have to do with each other. Where it all stands is layout.ts, how it looks space.ts.
import { type Card, type Group, type Member, type Run } from "../../lib/api";
import { type Seen, type Standing, threadTitle } from "../../lib/threads";
import { bandOf, floorThreads } from "../office/band/who";

export interface Job {
  id: number;
  title: string;
  /** Who has it; "" when nobody has. */
  who: string;
  /** "" when nobody is at it: whether it can start then says what comes before it. */
  state: "" | "done" | "run" | "handed" | "bad" | "ask";
  /** Why it is stuck, or what it asks. */
  says: string;
  /** The tasks it waits for. */
  after: number[];
}
export interface One {
  name: string;
  figure: string;
  does: "work" | "wait" | "stuck" | "ask" | "free";
}
export interface Zone {
  id: number;
  name: string;
  standing: Standing;
  steps: Job[];
  /** Who is there, each at their task; `at` null: without one. */
  people: { one: One; at: number | null }[];
  /** What is to come out of it; null: loose tasks, which lead nowhere. */
  goal: string | null;
}
export interface Link {
  a: number;
  b: number;
  /** How many files both change. */
  files: number;
  /** The one of the two that waits for the other. */
  waits?: number;
}
export interface Model {
  zones: Zone[];
  links: Link[];
}

/** What newer computers say about a task besides. */
type Known = Card & {
  /** Done without having been finished: it was not needed any more. */
  dropped?: string | null;
  /** The boss's open question about it. */
  asks?: number | null;
  open?: (NonNullable<Card["open"]> & { text?: string }) | null;
};
/** The step for a question that belongs to no task: the thread's number, negative. */
const askOf = (thread: number) => -Math.abs(thread) - 0.5;

export interface Read {
  groups: Group[];
  members: Record<number, Member[]>;
  cards: Record<number, Card[]>;
  liveRuns: Record<string, Run>;
  seen: Seen;
}

const DOES: Record<string, One["does"]> = { ask: "ask", stuck: "stuck", wait: "wait", free: "free" };

export function modelOf(s: Read, project: number, forms: Record<string, string>, here: number | null, now: number) {
  const threads = floorThreads(s.groups, project, here);
  const main = threads.find((g) => g.id === project);
  const band = bandOf(threads, s.members, forms, now, here, s.seen);

  const standing = new Map(band.groups.map((g) => [g.id, g.standing]));
  const zones: Zone[] = [];
  for (const g of threads) {
    const loose = g.id === project;
    const cards: Known[] = s.cards[g.id] ?? [];
    const open = cards.filter((c) => c.status !== "done").sort((a, b) => a.id - b.id);
    const doing = open.filter((c) => c.status === "doing" && !c.children?.length);
    // (the main chat is no piece of work: only what runs there is seen)
    if (loose ? !doing.length : !standing.has(g.id) && !doing.length) continue;

    // everybody at their task
    const people: Zone["people"] = [];
    for (const p of band.people) {
      const m = s.members[g.id]?.find((x) => x.name === p.name);
      const [last] = doing
        .filter((c) => c.assignee === p.name)
        .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      const at = p.at === null ? null : Number(p.at);
      if (at !== g.id && !(at === null && last && p.does === "free")) continue;
      const does = DOES[p.does] ?? "work";
      const run = s.liveRuns[`${g.id}:${p.name}`]?.card_id ?? m?.waiting?.card;
      const card = open.find((c) => c.id === run) ?? last;
      if (does === "free" && !card) continue;
      people.push({ one: { name: p.name, figure: p.figure ?? p.name, does }, at: card?.id ?? null });
    }
    const does = (c: Card, what: One["does"]) => people.some((p) => p.at === c.id && p.one.does === what);
    const says = g.work?.to_boss?.text ?? "";
    const stateOf = (c: Known): Job["state"] => {
      if (c.status === "done") return "done";
      if (c.asks || c.flags.includes("needs") || does(c, "ask")) return "ask";
      // (somebody at work on it: then it is not stuck, whatever was said before)
      if (does(c, "work")) return "run";
      if (c.open?.kind === "problem" || c.flags.includes("blocked") || does(c, "stuck")) return "bad";
      if (c.open?.kind === "finished") return "handed";
      return c.status === "doing" && !c.children?.length ? "run" : "";
    };
    const jobOf = (c: Known): Job => {
      const state = stateOf(c);
      const why = state === "ask" || state === "bad" ? (c.open?.text ?? "") : "";
      return {
        ...{ id: c.id, title: c.title, who: c.assignee ?? "", state },
        says: why || (state === "ask" ? says : ""),
        // (a task with parts is where its parts meet)
        after: [...new Set([...(c.after ?? c.waiting_on ?? []), ...(c.children ?? [])])],
      };
    };
    const steps = without(loose ? doing : [...cards].sort((a, b) => a.id - b.id), (c) => !!c.dropped).map(jobOf);
    const known = new Set(steps.map((x) => x.id));
    for (const x of steps) x.after = x.after.filter((id) => known.has(id));
    // a question that belongs to no task has a place of its own
    const state = standing.get(g.id) ?? "idle";
    if ((state === "asks" || state === "quiet") && !loose && !steps.some((x) => x.state === "ask")) {
      const by = people.find((p) => p.one.does === "ask") ?? people.find((p) => p.one.name === g.work?.to_boss?.who);
      const at = steps.find((x) => x.id === by?.at);
      if (at) Object.assign(at, { state: "ask", says });
      else {
        const who = by?.one.name ?? g.work?.to_boss?.who ?? "";
        steps.push({ id: askOf(g.id), title: says, who, state: "ask", says: "", after: [] });
        if (by) by.at = askOf(g.id);
      }
    }
    const goal = loose ? null : (g.work?.goal ?? "");
    zones.push({ id: g.id, name: threadTitle(g), standing: state, steps, people, goal });
  }
  // who answers for a thread stands at its goal, as long as they are nowhere else
  for (const z of zones) {
    const owner = threads.find((g) => g.id === z.id)?.work?.owner;
    if (!owner || !z.goal || zones.some((o) => o.people.some((p) => p.one.name === owner))) continue;
    z.people.push({ one: { name: owner, figure: forms[owner] ?? owner, does: "free" }, at: null });
  }
  return { zones, links: linksOf(threads, zones, main) } satisfies Model;
}

/** What is not to be done any more goes out of the plan: what waited for it waits for what it waited for. */
export function without<T extends { id: number; after?: number[] }>(steps: T[], gone: (s: T) => boolean): T[] {
  const by = new Map(steps.map((s) => [s.id, s]));
  const through = (id: number, seen: Set<number>): number[] => {
    const s = by.get(id);
    if (!s || seen.has(id)) return [];
    return gone(s) ? (s.after ?? []).flatMap((w) => through(w, new Set(seen).add(id))) : [id];
  };
  return steps
    .filter((s) => !gone(s))
    .map((s) => ({ ...s, after: [...new Set((s.after ?? []).flatMap((id) => through(id, new Set())))] }));
}

/** Which of the threads shown change the same files, or wait for one another. */
function linksOf(threads: Group[], zones: Zone[], main: Group | undefined): Link[] {
  if (!main) return [];
  const shown = new Set(zones.map((z) => z.id));
  const links = new Map<string, Link>();
  const link = (x: number, y: number) => {
    const [a, b] = x < y ? [x, y] : [y, x];
    if (a === b || !shown.has(a) || !shown.has(b)) return undefined;
    const known = links.get(`${a},${b}`) ?? { a, b, files: 0 };
    links.set(`${a},${b}`, known);
    return known;
  };
  for (const { threads: pair, files } of main.shares ?? []) {
    const l = files > 0 && link(...pair);
    if (l) l.files = files;
  }
  for (const g of threads)
    for (const id of g.work?.waiting_on ?? []) {
      const l = link(g.id, id);
      if (l) l.waits = g.id;
    }
  return [...links.values()];
}

/** Reads the space from the store, as text: the same one while nothing in it changes. */
export function modelReader(project: number, forms: Record<string, string>, here: number | null, now: number) {
  const parts = ["groups", "members", "cards", "liveRuns", "seen"] as const;
  let last: { of: Read; text: string } | undefined;
  return (s: Read) => {
    const was = last?.of;
    if (!last || parts.some((k) => was![k] !== s[k])) {
      const { groups, members, cards, liveRuns, seen } = s;
      const of = { groups, members, cards, liveRuns, seen };
      last = { of, text: JSON.stringify(modelOf(of, project, forms, here, now)) };
    }
    return last.text;
  };
}
