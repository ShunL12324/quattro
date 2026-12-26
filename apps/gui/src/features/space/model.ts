// What the space shows, read from the store: the threads in progress, the tasks and the people in them, and which
// threads have to do with each other. Where it all stands is layout.ts, how it looks space.ts.
import { type Card, type ChangeRoot, type Group, groupRef, type Member, type Run, sibling } from "../../lib/api";
import { type Seen, type Standing, threadTitle } from "../../lib/threads";
import { bandOf, floorThreads } from "../office/band/who";

export interface Job {
  id: number;
  title: string;
  /** Who has it; "" when nobody has. */
  who: string;
  /** It waits for the boss. */
  asks: boolean;
  /** Changed lines. */
  lines: number;
  /** The tasks shown here that it waits for. */
  after: number[];
}
export interface One {
  name: string;
  figure: string;
  does: "work" | "wait" | "stuck" | "ask" | "free";
}
/** One place in a thread: a task, who is at it, or both. */
export interface Slot {
  key: string;
  job?: Job;
  one?: One;
}
export interface Zone {
  id: number;
  name: string;
  standing: Standing;
  slots: Slot[];
  /** Who looks after the whole thread, without a task of their own there. */
  lead?: One;
  /** The finished tasks, the newest first. */
  done: Job[];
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

/** Open tasks nobody is at, at most this many in a thread; the board has them all. */
const OPEN = 6;
const DONE = 14;
/** The block for a question that belongs to no task: the thread's number, negative. */
const askOf = (thread: number) => -Math.abs(thread) - 0.5;

type Shares = { threads: [number, number]; files: number }[];
export interface Read {
  groups: Group[];
  members: Record<number, Member[]>;
  cards: Record<number, Card[]>;
  liveRuns: Record<string, Run>;
  changes: Record<number, { roots: ChangeRoot[] }>;
  seen: Seen;
}

const DOES: Record<string, One["does"]> = { ask: "ask", stuck: "stuck", wait: "wait", free: "free" };

export function modelOf(s: Read, project: number, forms: Record<string, string>, here: number | null, now: number) {
  const threads = floorThreads(s.groups, project, here);
  const main = threads.find((g) => g.id === project);
  const band = bandOf(threads, s.members, forms, now, here, s.seen);
  const roots = s.changes[project]?.roots ?? [];
  const lines = new Map<number, number>();
  for (const r of roots)
    if (r.card !== undefined)
      lines.set(
        r.card,
        (r.changed ?? r.files).reduce((n, f) => n + (f.added ?? 0) + (f.removed ?? 0), 0),
      );

  const standing = new Map(band.groups.map((g) => [g.id, g.standing]));
  const zones: Zone[] = [];
  for (const g of threads) {
    const cards = (s.cards[g.id] ?? []).filter((c) => !c.children?.length);
    const open = cards.filter((c) => c.status !== "done").sort((a, b) => a.id - b.id);
    const doing = open.filter((c) => c.status === "doing");
    if (!standing.has(g.id) && !doing.length) continue;
    const jobOf = (c: Card): Job => ({
      id: c.id,
      title: c.title,
      who: c.assignee ?? "",
      asks: false,
      lines: lines.get(c.id) ?? 0,
      after: c.waiting_on ?? c.after ?? [],
    });

    // everybody at their task; a second one at the same task, or one without, has a place of their own
    const slots: Slot[] = [];
    const taken = new Set<number>();
    let lead: One | undefined;
    for (const p of band.people) {
      const m = s.members[g.id]?.find((x) => x.name === p.name);
      const own = doing.filter((c) => c.assignee === p.name).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      const [last] = own;
      const at = p.at === null ? null : Number(p.at);
      if (at !== g.id && !(at === null && last && p.does === "free")) continue;
      const does = DOES[p.does] ?? "work";
      const run = s.liveRuns[`${g.id}:${p.name}`]?.card_id ?? m?.waiting?.card;
      const card = open.find((c) => c.id === run) ?? last;
      if (does === "free" && !card) continue;
      const one: One = { name: p.name, figure: p.figure ?? p.name, does };
      if (card && !taken.has(card.id)) {
        taken.add(card.id);
        slots.push({ key: `t${card.id}`, one, job: { ...jobOf(card), asks: does === "ask" } });
      } else if (m?.is_lead && !lead) lead = one;
      else slots.push({ key: `p${p.name}`, one });
    }
    const idle = open.filter((c) => !taken.has(c.id));
    idle.sort((a, b) => Number(b.status === "doing") - Number(a.status === "doing") || a.id - b.id);
    for (const c of idle.slice(0, OPEN)) slots.push({ key: `t${c.id}`, job: jobOf(c) });
    // a question that belongs to no task is a block of its own
    const state = standing.get(g.id) ?? "idle";
    if ((state === "asks" || state === "quiet") && !slots.some((x) => x.job?.asks)) {
      const by = [...slots.map((x) => x.one), lead].find((x) => x?.does === "ask")?.name;
      const who = by ?? g.work?.to_boss?.who ?? "";
      const at = slots.find((x) => x.one?.name === who);
      const job = { id: askOf(g.id), title: g.work?.to_boss?.text ?? "", who, asks: true, lines: 0, after: [] };
      if (at?.job) at.job.asks = true;
      else if (at) at.job = job;
      else slots.push({ key: `a${g.id}`, job });
    }
    // (alone in a thread they stand in the middle of it)
    if (lead && !slots.length) {
      slots.push({ key: `p${lead.name}`, one: lead });
      lead = undefined;
    }
    slots.sort((a, b) => (a.job?.id ?? 1e12) - (b.job?.id ?? 1e12) || a.key.localeCompare(b.key));
    const shown = new Set(slots.map((x) => x.job?.id));
    for (const x of slots) if (x.job) x.job.after = x.job.after.filter((id) => shown.has(id));
    const done = cards
      .filter((c) => c.status === "done")
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .slice(0, DONE)
      .map(jobOf);
    zones.push({ id: g.id, name: threadTitle(g), standing: state, slots, done, ...(lead && { lead }) });
  }
  return { zones, links: linksOf(threads, zones, main, roots) } satisfies Model;
}

/** Which of the threads shown change the same files, or wait for one another. */
function linksOf(threads: Group[], zones: Zone[], main: Group | undefined, roots: ChangeRoot[]): Link[] {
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
  const shares = (main as Group & { shares?: Shares }).shares;
  for (const { threads: pair, files } of shares ?? sharedBy(roots, main.id)) {
    const l = files > 0 && link(...pair);
    if (l) l.files = files;
  }
  for (const g of threads)
    for (const id of g.work?.waiting_on ?? []) {
      const l = link(g.id, sibling(g.id, id));
      if (l) l.waits = g.id;
    }
  return [...links.values()];
}

/** The same from the project's changes, for a service that does not send it. */
function sharedBy(roots: ChangeRoot[], project: number): Shares {
  const files = new Map<string, Set<string>>();
  for (const r of roots)
    for (const { path, threads } of r.shared ?? [])
      for (const t of threads) {
        const pair = [r.thread ?? groupRef(project).id, t].map((id) => sibling(project, id));
        const key = pair.sort((a, b) => a - b).join();
        files.set(key, (files.get(key) ?? new Set()).add(path));
      }
  return [...files].map(([key, all]) => ({ threads: key.split(",").map(Number) as [number, number], files: all.size }));
}

/** Reads the space from the store, as text: the same one while nothing in it changes. */
export function modelReader(project: number, forms: Record<string, string>, here: number | null, now: number) {
  const parts = ["groups", "members", "cards", "liveRuns", "changes", "seen"] as const;
  let last: { of: Read; text: string } | undefined;
  return (s: Read) => {
    const was = last?.of;
    if (!last || parts.some((k) => was![k] !== s[k])) {
      const { groups, members, cards, liveRuns, changes, seen } = s;
      const of = { groups, members, cards, liveRuns, changes, seen };
      last = { of, text: JSON.stringify(modelOf(of, project, forms, here, now)) };
    }
    return last.text;
  };
}
