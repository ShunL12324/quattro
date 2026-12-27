// What the Members view says, read from the store: who works on what, how far each thread is, what is stuck and why, what
// waits for the boss, and which threads have to do with each other. Only what the daemon really knows: where a fact is
// missing its text is "". Where it all stands is layout.ts, how it looks space.ts.
import type { Action, Card, Group, Member, Message, Run, Waiting } from "../../lib/api";
import { plain } from "../../lib/format";
import { liveKey } from "../../lib/store";
import { failedOf, type Seen, type Standing, standingOf, threadTitle } from "../../lib/threads";
import { floorThreads } from "../office/band/who";
import { doing } from "../office/seats";
import { currentAction, subject, waitingText } from "../runs/format";
import { looksOf } from "./looks";

export interface Job {
  id: number;
  title: string;
  /** Who has it, or of a question who asks it; "" when nobody does. */
  who: string;
  /** "" when it has not begun: whether it can start then says what comes before it. */
  state: "" | "done" | "run" | "handed" | "bad" | "ask";
  /** It is in progress, but nobody is at it now. */
  idle?: boolean;
  /** Why it is stuck, or what it asks, in one line. */
  says: string;
  /** The tasks it waits for, finished ones too. */
  after: number[];
  /** The task it is a part of. */
  part?: string;
  /** What is there when it is finished, in one line. */
  outcome?: string;
  /** The points on the way there. */
  checkpoints?: { text: string; done: boolean }[];
  /** What came out of it, in one line; only of a finished one. */
  result?: string;
}
export interface One {
  name: string;
  /** Their look (looks.ts). */
  figure: string;
  does: "work" | "wait" | "stuck" | "ask" | "free";
  /** Since when; "" when nobody knows. */
  since: string;
}
/** What holds a thread up. */
export interface Held {
  /** `ask`: waits for the boss. `failed`: a member's turn broke off. `bad`: a task somebody reported. `stopped`:
   *  somebody stopped it. `waits`: for other threads. `handed`: nobody accepted it yet. */
  is: "ask" | "failed" | "bad" | "stopped" | "waits" | "handed";
  /** In their own words, in one line; of a question nobody wrote down, the task it is about. */
  says: string;
  who: string;
  /** The task it is about, if any. */
  at: number | null;
  since: string;
  /** How many others of this kind there are. */
  more: number;
}
export interface Zone {
  id: number;
  name: string;
  standing: Standing;
  /** The tasks that have no parts and were not dropped; in Headquarters only those in progress. */
  steps: Job[];
  /** How many of the tasks are finished, and of how many. */
  done: number;
  total: number;
  /** Who is there, each at their task, never at a finished one; `at` null: without one. Somebody at work in two
   *  threads is in both. */
  people: { one: One; at: number | null }[];
  /** Those of them seen while all threads are in view: who works, is stuck or asks the boss; when nobody does, who
   *  waits; else who rests. */
  front: Zone["people"];
  /** What is to come out of it, in one line; null: loose tasks, which lead nowhere. */
  goal: string | null;
  /** Null when nothing does. */
  held: Held | null;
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
  /** What needs the boss first, then what is stuck, what is worked on, and the rest; the newest first in each. */
  zones: Zone[];
  links: Link[];
}

/** The step for a question that belongs to no task: the thread's number, negative. */
const askOf = (thread: number) => -Math.abs(thread) - 0.5;

export interface Read {
  groups: Group[];
  members: Record<number, Member[]>;
  cards: Record<number, Card[]>;
  liveRuns: Record<string, Run>;
  /** The open questions to the boss, as far as they are read (`actions.loadAsks`). */
  asks: Record<number, Message[]>;
  seen: Seen;
}

const isHanded = (c: Card) => c.open?.kind === "finished";
const before = (c: Card) => c.after ?? c.waiting_on ?? [];
/** How Headquarters stands, or a talk of an older daemon that says no more. */
const bare = (g: Group): Standing =>
  g.closed_at ? "done" : g.waiting ? "asks" : g.at_work?.length ? "working" : g.waited_for?.length ? "waits" : "idle";

/** Who does something, before who waits, before who rests. */
const strength = ({ does }: One) => (does === "free" ? 0 : does === "wait" ? 1 : 2);

export function modelOf(s: Read, project: number, forms: Record<string, string>, here: number | null): Model {
  const looks = looksOf(forms);
  const threads = floorThreads(s.groups, project, here);
  let zones = threads.map((g) => zoneOf(g, s, looks));
  // everybody is where they do something; only who does nothing anywhere rests at their task
  const most = new Map<string, number>();
  for (const z of zones)
    for (const { one } of z.people) most.set(one.name, Math.max(most.get(one.name) ?? 0, strength(one)));
  for (const z of zones) z.people = z.people.filter(({ one }) => strength(one) === most.get(one.name));

  // (Headquarters is no piece of work: it is seen while somebody does something there, or a task there asks or is
  // stuck; a task in progress with nobody at it does not count. A talk that rests is not seen either)
  for (const z of zones)
    if (z.goal === null) z.people = z.people.filter(({ one, at }) => at !== null || strength(one) === 2);
  zones = zones.filter(({ id, steps, people, goal, held, standing }) =>
    goal === null
      ? steps.some((x) => x.state === "ask" || x.state === "bad") || people.some((p) => strength(p.one) === 2)
      : id === here || steps.length || people.length || goal || held || standing !== "idle",
  );
  // who answers for a thread stands at its goal, as long as they are nowhere else
  for (const z of zones) {
    const owner = threads.find((g) => g.id === z.id)?.work?.owner;
    if (!owner || !z.goal || zones.some((o) => o.people.some((p) => p.one.name === owner))) continue;
    z.people.push({ one: { name: owner, figure: looks[owner] ?? owner, does: "free", since: "" }, at: null });
  }
  for (const z of zones) {
    const top = Math.max(...z.people.map(({ one }) => strength(one)));
    z.front = z.people.filter(({ one }) => strength(one) === top);
  }
  const level = ({ held, standing }: Zone) =>
    held?.is === "ask"
      ? 0
      : held && ["failed", "bad", "stopped"].includes(held.is)
        ? 1
        : standing === "working"
          ? 2
          : 3;
  const born = new Map(threads.map((g) => [g.id, Date.parse(g.created_at)]));
  zones.sort((a, b) => level(a) - level(b) || born.get(b.id)! - born.get(a.id)! || b.id - a.id);
  return {
    zones,
    links: linksOf(
      threads,
      zones,
      s.groups.find((g) => g.id === project),
    ),
  };
}

function zoneOf(g: Group, s: Read, looks: Record<string, string>): Zone {
  const home = g.project === undefined;
  const members = s.members[g.id] ?? [];
  const asks = s.asks[g.id] ?? [];
  const cards = without(s.cards[g.id] ?? [], (c) => !!c.dropped);
  const open = cards.filter((c) => c.status !== "done");
  const leaves = cards.filter((c) => !c.children?.length);
  const standing: Standing = g.work && !home ? standingOf(g, s.seen) : bare(g);
  const told = standing === "quiet" ? g.work?.to_boss : undefined;

  // everybody at their task
  const people: Zone["people"] = [];
  for (const m of members) {
    const own = leaves
      .filter((c) => c.assignee === m.name && c.status === "doing")
      .sort((a, b) => Number(isHanded(a)) - Number(isHanded(b)) || b.updated_at.localeCompare(a.updated_at));
    const person = (does: One["does"], at: number | null | undefined, since?: string | null) =>
      people.push({
        one: { name: m.name, figure: looks[m.name] ?? m.name, does, since: since ?? "" },
        at: at ?? null,
      });
    const leaf = (id: number | null | undefined) => leaves.find((c) => c.id === id && c.status !== "done")?.id;
    const run = s.liveRuns[liveKey(g.id, m.name)];
    const now = doing(m);
    const ask = asks.find((a) => a.sender === m.name);
    if (ask || now === "ask")
      person(
        "ask",
        leaves.find((c) => ask && c.asks === ask.id)?.id ?? leaf(m.waiting?.card) ?? leaf(run?.card_id) ?? own[0]?.id,
        ask?.created_at ?? m.waiting?.since,
      );
    else if (now === "work") {
      // (with several tasks in progress nobody can say which one it is)
      const free = own.filter((c) => !isHanded(c));
      person("work", leaf(run?.card_id) ?? (free.length === 1 ? free[0].id : null), run?.started_at);
    } else if (now === "stuck") person("stuck", own[0]?.id, m.last_turn_at);
    else if (told?.who === m.name) person("ask", own[0]?.id);
    else if (m.waiting?.kind === "review") person("wait", leaf(m.waiting.card) ?? own[0]?.id, m.waiting.since);
    else if (now === "wait") {
      // (`card` is what they wait for: they stand at their own task that waits for it)
      const for_ = m.waiting!.kind === "card" ? m.waiting!.card : null;
      const by = leaves.filter((c) => c.assignee === m.name && c.status !== "done" && c.waiting_on?.includes(for_!));
      // (a task they are in the middle of comes before one not begun, which may wait for that very task)
      const begun = by.find((c) => c.status === "doing") ?? own.find((c) => !isHanded(c));
      const at = begun ?? by[0] ?? own[0];
      // (their own task in progress does not wait only because a later one of theirs does: they rest there)
      const rests = for_ !== null && at?.status === "doing" && !isHanded(at) && !at.waiting_on?.includes(for_);
      person(rests ? "free" : "wait", at?.id, rests ? null : m.waiting!.since);
    } else if (own.length && !home) {
      const { open } = own[0];
      const waits = isHanded(own[0]) || (open?.kind === "question" && open.by === m.name);
      person(waits ? "wait" : "free", own[0].id, waits ? open!.at : null);
    }
  }

  const at = (c: Card, does: One["does"]) => people.find((p) => p.at === c.id && p.one.does === does)?.one;
  const asking = (c: Card) => !!c.asks || c.flags.includes("needs") || !!at(c, "ask");
  const problem = (c: Card) =>
    !asking(c) && !at(c, "work") && (c.open?.kind === "problem" || c.flags.includes("blocked"));
  // (whoever waits or rests at a stuck task is stuck; `broke`: whose turn broke off)
  const broke = new Set(people.filter(({ one }) => one.does === "stuck").map(({ one }) => one.name));
  for (const p of people) {
    const c = strength(p.one) < 2 && leaves.find((c) => c.id === p.at);
    if (c && problem(c)) p.one = { ...p.one, does: "stuck", since: c.open?.at ?? p.one.since };
  }
  const error = (name: string) => line(members.find((m) => m.name === name)?.activity ?? "");
  const asker = (c: Card) => asks.find((a) => a.id === c.asks)?.sender ?? at(c, "ask")?.name;
  const question = (c: Card) => {
    const who = at(c, "ask")?.name;
    const by = asks.find((a) => a.id === c.asks) ?? asks.find((a) => a.sender === who);
    return by ? questionOf(by) : (c.open && c.open.kind !== "finished" && line(c.open.text ?? "")) || saidBy(who);
  };
  const saidBy = (name?: string) => {
    // (without a card `what` is the question itself, else only the card's title)
    const w = members.find((m) => m.name === name)?.waiting;
    if (w?.kind === "boss" && w.card === null) return asked(w.what);
    return told && told.who === name ? asked(told.text) : "";
  };

  const parts = new Map(cards.filter((c) => c.children?.length).map((c) => [c.id, c]));
  const known = new Set(leaves.map((c) => c.id));
  const comes = (c: Card): number[] => {
    const parent = parts.get(c.parent ?? NaN);
    // (what comes after a task comes after all its parts)
    const ids = [...before(c), ...(parent ? before(parent) : [])].filter((id) => id !== parent?.id);
    const each = ids.flatMap((id) => (parts.has(id) ? parts.get(id)!.children! : [id]));
    return [...new Set(each)].filter((id) => known.has(id) && id !== c.id);
  };
  const steps = leaves
    .filter((c) => !home || c.status === "doing")
    .sort((a, b) => a.id - b.id)
    .map((c): Job => {
      const failed = at(c, "stuck");
      const works = !!at(c, "work");
      const state: Job["state"] =
        c.status === "done"
          ? "done"
          : asking(c)
            ? "ask"
            : works
              ? "run"
              : failed || problem(c)
                ? "bad"
                : isHanded(c)
                  ? "handed"
                  : c.status === "doing"
                    ? "run"
                    : "";
      const says =
        state === "ask"
          ? question(c)
          : state === "bad"
            ? (failed && broke.has(failed.name) && error(failed.name)) || line(c.open?.text ?? "")
            : "";
      const part = parts.get(c.parent ?? NaN)?.title;
      return {
        ...{ id: c.id, title: c.title, who: (state === "ask" && asker(c)) || (c.assignee ?? "") },
        ...{ state, says, after: comes(c) },
        ...(state === "run" && !works && { idle: true }),
        ...(part && { part }),
        ...toldOf(c),
      };
    });

  const waits = (g.work?.waiting_on ?? []).flatMap((id) => {
    const other = s.groups.find((x) => x.id === id);
    return other && !other.closed_at ? [threadTitle(other)] : [];
  });
  const heldBy = (): Held | null => {
    const held = (is: Held["is"], list: Omit<Held, "is" | "more">[]): Held | null =>
      list.length ? { is, ...list[0], more: list.length - 1 } : null;
    const card = (c: Card, says: string, who: string) => ({
      ...{ says, who, at: known.has(c.id) ? c.id : null },
      since: c.open?.at ?? "",
    });
    const byPerson = (does: One["does"], says: (name: string) => string) =>
      people
        .filter((p) => p.one.does === does)
        .map(({ one, at }) => ({ says: says(one.name), who: one.name, at, since: one.since }));
    // (a question somebody asked, and those that only stand on a card)
    const byCard = open
      .filter((c) => asking(c) && !at(c, "ask"))
      .map((c) => {
        const by = asks.find((a) => a.id === c.asks);
        return { ...card(c, question(c), by?.sender ?? c.assignee ?? ""), ...(by && { since: by.created_at }) };
      })
      .filter((h) => !people.some(({ one }) => one.does === "ask" && one.name === h.who));
    const people_ = byPerson("ask", (name) => {
      const by = asks.find((a) => a.sender === name);
      const c = open.find((c) => at(c, "ask")?.name === name);
      return by ? questionOf(by) : c ? question(c) : saidBy(name);
    });
    const asking_ = [...people_, ...byCard].map((h) => ({
      ...h,
      says: h.says || (open.find((c) => c.id === h.at)?.title ?? ""),
    }));
    const failed = failedOf(g) ?? "";
    return (
      held("ask", asking_) ??
      // (the thread says that something waits, and what it is was not read yet)
      (standing === "asks" || standing === "quiet"
        ? held("ask", [
            {
              says: told ? asked(told.text) : asks[0] ? questionOf(asks[0]) : "",
              who: told?.who ?? asks[0]?.sender ?? "",
              at: null,
              since: "",
            },
          ])
        : null) ??
      held(
        "failed",
        byPerson("stuck", error)
          .filter(({ who }) => broke.has(who))
          .sort((a, b) => Number(b.who === failed) - Number(a.who === failed)),
      ) ??
      held(
        "bad",
        open
          .filter(problem)
          .map((c) =>
            card(c, line(c.open?.kind === "problem" ? (c.open.text ?? "") : ""), c.open?.by ?? c.assignee ?? ""),
          ),
      ) ??
      (standing === "stopped"
        ? held("stopped", [{ says: "", who: g.work?.owner ?? "", at: null, since: g.work?.since ?? "" }])
        : null) ??
      (waits.length && standing !== "working"
        ? held("waits", [{ says: waits.join(", "), who: "", at: null, since: g.work?.since ?? "" }])
        : null) ??
      (standing !== "working"
        ? held(
            "handed",
            open.filter((c) => known.has(c.id) && isHanded(c)).map((c) => card(c, "", c.assignee ?? "")),
          )
        : null)
    );
  };
  const held = standing === "done" ? null : heldBy();
  // a question that belongs to no task has a place of its own on the map
  if (held?.is === "ask" && held.at === null && !home && !steps.some((x) => x.state === "ask")) {
    const id = askOf(g.id);
    steps.push({ id, title: held.says, who: held.who, state: "ask", says: "", after: [] });
    const by = people.find((p) => p.one.name === held.who);
    if (by && by.at === null) by.at = id;
  }
  const work = steps.filter((x) => x.id > 0);
  return {
    ...{ id: g.id, name: threadTitle(g), standing, steps, people, front: people, held },
    ...{ done: work.filter((x) => x.state === "done").length, total: work.length },
    goal: home ? null : aimOf(g.work),
  };
}

/** What the task itself says of its end and of the way there; nothing where it says nothing. */
function toldOf({ status, outcome, checkpoints, result }: Card): Pick<Job, "outcome" | "checkpoints" | "result"> {
  const [end, came] = [line(outcome ?? ""), status === "done" ? line(result?.text ?? "") : ""];
  return {
    ...(end && { outcome: end }),
    ...(checkpoints?.length && { checkpoints: checkpoints.map(({ text, done }) => ({ text: line(text), done })) }),
    ...(came && { result: came }),
  };
}

/** Without the marks of a chat message, and whom it is written to. */
const words = (l: string) => plain(l).replace(/^\s*(@[\w-]+[\s,:，：]*)+/, "");
/** The first line somebody wrote. */
const line = (text: string) => text.split(/\r?\n/).map(words).find(Boolean) ?? "";
/** A thread's outcome as the daemon reads it out of the goal, else the goal's first line without that label. */
const aimOf = (work: Group["work"]) =>
  line(work?.outcome ?? "") || line((work?.goal ?? "").replace(/^[\s*]*outcome[ \t*]*:[ \t*]*/i, ""));
/** The question in what somebody wrote to the boss: its first sentence with a question mark, else the first line. */
const asked = (text: string) =>
  text
    .split(/\r?\n/)
    .flatMap((l) => words(l).match(/.+?(?:[.!?](?=\s|$)|[。！？]|$)/g) ?? [])
    .find((x) => /[?？]\s*$/.test(x))
    ?.trim() ?? line(text);
const questionOf = (m: Message) => asked(m.ask?.prompt ?? m.text);

/** What is not to be done any more goes out of the plan: what waited for it waits for what it waited for. */
export function without<T extends { id: number; after?: number[] }>(steps: T[], gone: (s: T) => boolean): T[] {
  if (!steps.some(gone)) return steps;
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

const PARTS = ["groups", "members", "cards", "liveRuns", "asks", "seen"] as const;

/** Reads the space from the store: the same object while nothing in it changes. */
export function modelReader(project: number, forms: Record<string, string>, here: number | null) {
  let last: { of: Read; text: string; model: Model } | undefined;
  return (s: Read): Model => {
    if (last && PARTS.every((k) => last!.of[k] === s[k])) return last.model;
    const { groups, members, cards, liveRuns, asks, seen } = s;
    const of = { groups, members, cards, liveRuns, asks, seen };
    const model = modelOf(of, project, forms, here);
    const text = JSON.stringify(model);
    last = { of, text, model: last?.text === text ? last.model : model };
    return last.model;
  };
}

/** Reads who is held up in these threads, and why, by the same rule as the space; "" when nobody wrote it down. The keys
 *  are `personKey`s; the same object while nothing in it changes. */
export function stuckReader(threads: number[]) {
  let of: Read | undefined;
  let last: Record<string, string> = {};
  return (s: Read): Record<string, string> => {
    if (of && PARTS.every((k) => of![k] === s[k])) return last;
    const { groups, members, cards, liveRuns, asks, seen } = s;
    of = { groups, members, cards, liveRuns, asks, seen };
    const stuck: Record<string, string> = {};
    for (const g of groups.filter((g) => threads.includes(g.id))) {
      const { people, steps } = zoneOf(g, of, {});
      for (const { one, at } of people)
        if (one.does === "stuck") {
          const m = members[g.id].find((x) => x.name === one.name)!;
          const own = m.status === "error" ? line(m.activity) : steps.find((x) => x.id === at)?.says;
          stuck[personKey(g.id, one.name)] = own ?? "";
        }
    }
    if (JSON.stringify(stuck) !== JSON.stringify(last)) last = stuck;
    return last;
  };
}

/** What somebody does right now, in a few words. */
export interface Now {
  /** Null while they wait, or when their turn broke off. */
  kind: Action["kind"] | null;
  words: string;
}
/** The key of a person in a thread in what `nowReader` reads. */
export const personKey = liveKey;

/** Reads what everybody in the space does now. This changes with every step of theirs and moves nobody, so it is read
 *  apart from the model; the same object while no word of it changes. `verb`: the word for a kind of step;
 *  `failed`: what stands there when nobody knows why a turn broke off. */
export function nowReader({ zones }: Model, verb: (kind: Action["kind"]) => string, failed: string) {
  const where = zones.flatMap((z) => z.people.map((p) => ({ thread: z.id, name: p.one.name, ...p })));
  // (whoever rests at their own task waits for nothing there, nor does anybody wait for the task they are at)
  const rests = (w: Waiting, one: One, at: number | null) =>
    w.kind === "card" && ((one.does === "free" && at !== null) || w.card === at);
  let of: Read["members"] | undefined;
  let last: { text: string; now: Record<string, Now> } | undefined;
  return (s: Pick<Read, "members">): Record<string, Now> => {
    if (last && of === s.members) return last.now;
    of = s.members;
    const now: Record<string, Now> = {};
    for (const { thread, name, one, at } of where) {
      const m = s.members[thread]?.find((x) => x.name === name);
      if (!m) continue;
      const step = m.status === "working" ? currentAction(m) : null;
      const words = step
        ? `${verb(step.kind)} ${subject(step, true)}`.trim()
        : m.status === "error"
          ? line(m.activity) || failed
          : m.status === "idle" && m.waiting && !rests(m.waiting, one, at)
            ? // (numbers of tasks say nothing in a picture)
              waitingText({ ...m.waiting, card: null }, m.waiting.kind === "card")
            : "";
      if (words) now[personKey(thread, name)] = { kind: step?.kind ?? null, words };
    }
    const text = JSON.stringify(now);
    if (last?.text !== text) last = { text, now };
    return last.now;
  };
}
