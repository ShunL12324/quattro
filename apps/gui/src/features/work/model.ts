// What the Members view says, read from the store: who works on what, how far each thread is, what is stuck and why, what
// waits for the boss, and which threads have to do with each other. Only what the daemon really knows: where a fact is
// missing its text is "". Where it all stands is layout.ts, how it looks space.ts.
import type { Action, Card, Group, Member, Message, Run, Waiting } from "../../lib/api";
import { type CardStanding, cardStanding } from "../../lib/cards";
import { failedTasks, failureWords } from "../../lib/failed";
import { plain, triesAgainText } from "../../lib/format";
import { liveKey } from "../../lib/store";
import { failedOf, type Seen, type Standing, standingOf, threadTitle } from "../../lib/threads";
import { floorThreads } from "../office/band/who";
import { doing } from "../office/seats";
import { currentAction, waitingText } from "../runs/format";
import { type Deed, deedOf } from "./deed";

export interface Job {
  id: number;
  title: string;
  /** Who has it, or of a question who asks it; "" when nobody does. */
  who: string;
  /** "" when it has not begun: whether it can start then says what comes before it. */
  state: "" | "done" | "run" | "handed" | "question" | "bad" | "ask";
  /** It is in progress, but nobody is at it now. */
  idle?: boolean;
  /** What the member at it does: they work, or their turn broke off (then the task failed, and its state is "bad"). */
  member?: "works" | "broke";
  /** Why it or the member at it is stuck, or what it asks, in one line. */
  says: string;
  /** Exact pending decision message ID when uniquely known; `null` when no unambiguous pending decision matches. */
  askId?: number | null;
  /** The tasks it waits for, finished ones too. */
  after: number[];
  /** The task it is a part of. */
  part?: string;
  /** The number of that task: two can have the same title. */
  partId?: number;
  /** What is there when it is finished, in one line. */
  outcome?: string;
  /** The points on the way there. */
  checkpoints?: { text: string; done: boolean }[];
  /** What came out of it, in one line; only of a finished one. */
  result?: string;
  /** When it was finished. */
  finished?: string;
}
export interface One {
  name: string;
  /** Who they look like (design/figures.ts). */
  figure: string;
  does: "work" | "wait" | "stuck" | "ask" | "free";
  /** Since when; "" when nobody knows. */
  since: string;
}
/** What holds a thread up. */
interface Held {
  /** `ask`: waits for the boss. `failed`: a member's turn broke off. `bad`: a task somebody reported. `stopped`:
   *  somebody stopped it. `waits`: for other threads. `handed`: nobody accepted it yet. */
  is: "ask" | "failed" | "bad" | "stopped" | "waits" | "handed";
  /** In their own words, in one line; of a question nobody wrote down, the task it is about. */
  says: string;
  who: string;
  /** The task it is about, if any. */
  at: number | null;
  /** Exact pending decision message ID when uniquely known; `null` when no unambiguous pending decision matches. */
  askId?: number | null;
  since: string;
  /** How many others of this kind there are. */
  more: number;
  /** All tasks are finished: it holds nothing up any more. */
  over?: boolean;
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
  /** What was said of it last, in one line, as the thread list shows it; `who` is "" for a note on the work. */
  last?: { who: string; text: string } | null;
}
interface Link {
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

/** The step for a question that belongs to no task: the thread's number, negative. With several of them each further
 *  one has the number of its question. */
const askOf = (thread: number) => -Math.abs(thread) - 0.5;
const nextAskOf = (ask: number) => -Math.abs(ask) - 0.25;

export interface Read {
  groups: Group[];
  members: Record<number, Member[]>;
  cards: Record<number, Card[]>;
  liveRuns: Record<string, Run>;
  /** The open questions to the boss, as far as they are read (`actions.loadAsks`). */
  asks: Record<number, Message[]>;
  seen: Seen;
  /** They tell which task a failed turn was at. */
  messages?: Record<number, Message[]>;
}

const isHanded = (c: Card) => c.open?.kind === "finished";
const before = (c: Card) => c.after ?? c.waiting_on ?? [];
/** How Headquarters stands, or a talk of an older daemon that says no more. */
const bare = (g: Group): Standing =>
  g.closed_at ? "done" : g.waiting ? "asks" : g.at_work?.length ? "working" : g.waited_for?.length ? "waits" : "idle";

/** Who does something, before who waits, before who rests. */
const strength = ({ does }: One) => (does === "free" ? 0 : does === "wait" ? 1 : 2);

export function modelOf(s: Read, project: number, forms: Record<string, string>, here: number | null): Model {
  const threads = floorThreads(s.groups, project, here);
  let zones = threads.map((g) => zoneOf(g, s, forms));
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
    z.people.push({ one: { name: owner, figure: forms[owner] ?? owner, does: "free", since: "" }, at: null });
  }
  for (const z of zones) {
    const top = Math.max(...z.people.map(({ one }) => strength(one)));
    z.front = z.people.filter(({ one }) => strength(one) === top);
  }
  const level = ({ held, standing }: Zone) =>
    held?.is === "ask"
      ? 0
      : held && !held.over && ["failed", "bad", "stopped"].includes(held.is)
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

interface ZoneData {
  g: Group;
  s: Read;
  forms: Record<string, string>;
  home: boolean;
  members: Member[];
  asks: Message[];
  cards: Card[];
  open: Card[];
  leaves: Card[];
  standing: Standing;
  told: { who: string; text: string } | null | undefined;
  /** The task of each member whose last turn failed there (not waiting for an automatic retry). */
  failed: Map<string, number>;
  /** The task of each member waiting for an automatic retry there. */
  retrying: Map<string, number>;
}

const personAt = (people: Zone["people"], c: Card, does: One["does"]) =>
  people.find((p) => p.at === c.id && p.one.does === does)?.one;
const isAsking = (c: Card) => cardStanding(c) === "boss";
const isProblem = (c: Card) => cardStanding(c) === "stuck";

function saidByMember(d: ZoneData, name?: string) {
  // (without a card `what` is the question itself, else only the card's title)
  const w = d.members.find((m) => m.name === name)?.waiting;
  if (w?.kind === "boss" && w.card === null) return asked(w.what);
  return d.told && d.told.who === name ? asked(d.told.text) : "";
}

/** The questions of a member that no (other) task names. */
function looseAsksBy(d: ZoneData, who: string, excludeCard?: number) {
  const claimed = new Set(
    d.cards.filter((x) => x.id !== excludeCard && typeof x.asks === "number").map((x) => x.asks!),
  );
  return d.asks.filter((a) => a.sender === who && !claimed.has(a.id));
}

function uniqueAskBy(d: ZoneData, who: string | undefined, excludeCard?: number): number | undefined {
  const matches = who ? looseAsksBy(d, who, excludeCard) : [];
  return matches.length === 1 ? matches[0].id : undefined;
}

function askIdForCard(d: ZoneData, people: Zone["people"], c: Card): number | undefined {
  if (typeof c.asks === "number") return c.asks;
  const asker = personAt(people, c, "ask")?.name;
  const who = asker ?? c.assignee ?? undefined;
  if (!who) return undefined;
  const id = uniqueAskBy(d, who, c.id);
  if (id === undefined || asker === who) return id;
  const competes = d.open.some(
    (x) =>
      x.id !== c.id &&
      typeof x.asks !== "number" &&
      isAsking(x) &&
      (personAt(people, x, "ask")?.name === who || x.assignee === who),
  );
  return competes ? undefined : id;
}

function questionText(d: ZoneData, people: Zone["people"], c: Card) {
  const who = personAt(people, c, "ask")?.name;
  const aid = askIdForCard(d, people, c);
  const by = aid !== undefined ? d.asks.find((a) => a.id === aid) : undefined;
  return by
    ? questionOf(by)
    : (c.open && c.open.kind !== "finished" && line(c.open.text ?? "")) || saidByMember(d, who);
}

/** Why a member's turn broke off. */
function brokeOff(d: ZoneData, name: string) {
  const m = d.members.find((x) => x.name === name);
  return m ? line(failureWords(d.s, d.g.id, m)) : "";
}

function makePerson(
  m: Member,
  d: ZoneData,
  does: One["does"],
  at: number | null | undefined,
  since?: string | null,
): Zone["people"][number] {
  return {
    one: { name: m.name, figure: d.forms[m.name] ?? m.name, does, since: since ?? "" },
    at: at ?? null,
  };
}

function openLeafId(d: ZoneData, id: number | null | undefined): number | undefined {
  return d.leaves.find((c) => c.id === id && c.status !== "done")?.id;
}

function waitingMemberEntry(m: Member, d: ZoneData, own: Card[]): Zone["people"][number] {
  // (`card` is what they wait for: they stand at their own task that waits for it)
  const for_ = m.waiting!.kind === "card" ? m.waiting!.card : null;
  const by = d.leaves.filter((c) => c.assignee === m.name && c.status !== "done" && c.waiting_on?.includes(for_!));
  // (a task they are in the middle of comes before one not begun, which may wait for that very task)
  const begun = by.find((c) => c.status === "doing") ?? own.find((c) => !isHanded(c));
  const at = begun ?? by[0] ?? own[0];
  // (their own task in progress does not wait only because a later one of theirs does: they rest there)
  const rests = for_ !== null && at?.status === "doing" && !isHanded(at) && !at.waiting_on?.includes(for_);
  return makePerson(m, d, rests ? "free" : "wait", at?.id, rests ? null : m.waiting!.since);
}

function idleOwnEntry(m: Member, d: ZoneData, own: Card[]): Zone["people"][number] | null {
  if (!own.length || d.home) return null;
  const { open } = own[0];
  const waits = isHanded(own[0]) || (open?.kind === "question" && open.by === m.name);
  return makePerson(m, d, waits ? "wait" : "free", own[0].id, waits ? open!.at : null);
}

function askingMemberEntry(m: Member, d: ZoneData, own: Card[], ask: Message | undefined): Zone["people"][number] {
  const run = d.s.liveRuns[liveKey(d.g.id, m.name)];
  // (only at a task that waits for the boss itself: a question that names none has a place of its own)
  const fits = (c: Card | undefined) => c && isAsking(c) && (!ask || c.asks == null || c.asks === ask.id);
  const leaf = (id: number | null | undefined) => d.leaves.find((c) => c.id === id);
  const at = [
    d.leaves.find((c) => ask && c.asks === ask.id),
    leaf(m.waiting?.card),
    leaf(run?.card_id),
    ...own,
    ...d.leaves.filter((c) => c.assignee === m.name),
  ].find(fits);
  return makePerson(m, d, "ask", at?.id, ask?.created_at ?? m.waiting?.since);
}

function workingMemberEntry(m: Member, d: ZoneData, own: Card[]): Zone["people"][number] {
  const run = d.s.liveRuns[liveKey(d.g.id, m.name)];
  // (with several tasks in progress nobody can say which one it is)
  const free = own.filter((c) => !isHanded(c));
  const at = openLeafId(d, run?.card_id) ?? (free.length === 1 ? free[0].id : null);
  return makePerson(m, d, "work", at, run?.started_at);
}

function memberEntry(m: Member, d: ZoneData): Zone["people"][number] | null {
  const own = d.leaves
    .filter((c) => c.assignee === m.name && c.status === "doing")
    .sort((a, b) => Number(isHanded(a)) - Number(isHanded(b)) || b.updated_at.localeCompare(a.updated_at));
  const now = doing(m);
  const ask = d.asks.find((a) => a.sender === m.name);
  if (ask || now === "ask") return askingMemberEntry(m, d, own, ask);
  if (now === "work") return workingMemberEntry(m, d, own);
  if (now === "stuck")
    return makePerson(m, d, "stuck", openLeafId(d, d.failed.get(m.name)) ?? own[0]?.id, m.last_turn_at);
  if (d.told?.who === m.name) return makePerson(m, d, "ask", own.find(isAsking)?.id);
  if (m.waiting?.kind === "review")
    return makePerson(m, d, "wait", openLeafId(d, m.waiting.card) ?? own[0]?.id, m.waiting.since);
  if (now === "wait" && !m.waiting)
    return makePerson(m, d, "wait", openLeafId(d, d.retrying.get(m.name)) ?? own[0]?.id, m.last_turn_at);
  if (now === "wait") return waitingMemberEntry(m, d, own);
  return idleOwnEntry(m, d, own);
}

function zonePeople(d: ZoneData) {
  const people: Zone["people"] = [];
  for (const m of d.members) {
    const entry = memberEntry(m, d);
    if (entry) people.push(entry);
  }
  // (whoever waits or rests at a stuck task is stuck; `broke`: whose turn broke off)
  const broke = new Set(people.filter(({ one }) => one.does === "stuck").map(({ one }) => one.name));
  for (const p of people) {
    const c = strength(p.one) < 2 && d.leaves.find((c) => c.id === p.at);
    if (c && isProblem(c)) p.one = { ...p.one, does: "stuck", since: c.open?.at ?? p.one.since };
  }
  return { people, broke };
}

const STATES: Record<CardStanding, Job["state"]> = {
  ...{ done: "done", dropped: "done", boss: "ask", stuck: "bad" },
  ...{ question: "question", handed: "handed", doing: "run", todo: "" },
};

function zoneSteps(d: ZoneData, people: Zone["people"], known: Set<number>): Job[] {
  const parts = new Map(d.cards.filter((c) => c.children?.length).map((c) => [c.id, c]));
  const error = (name: string) => brokeOff(d, name);
  const says = (c: Card, state: Job["state"], failed: boolean) => {
    if (state === "ask") return questionText(d, people, c);
    const why = state === "bad" || state === "question" ? line(c.open?.text ?? "") : "";
    return (failed && error(c.assignee!)) || why;
  };
  const asker = (c: Card) => d.asks.find((a) => a.id === c.asks)?.sender ?? personAt(people, c, "ask")?.name;
  const comes = (c: Card): number[] => {
    const parent = parts.get(c.parent ?? NaN);
    // (what comes after a task comes after all its parts)
    const ids = [...before(c), ...(parent ? before(parent) : [])].filter((id) => id !== parent?.id);
    const each = ids.flatMap((id) => (parts.has(id) ? parts.get(id)!.children! : [id]));
    return [...new Set(each)].filter((id) => known.has(id) && id !== c.id);
  };
  return d.leaves
    .filter((c) => !d.home || c.status === "doing")
    .sort((a, b) => a.id - b.id)
    .map((c): Job => {
      const failed = !!c.assignee && d.failed.get(c.assignee) === c.id;
      const works = !!personAt(people, c, "work");
      const state = failed ? "bad" : STATES[cardStanding(c)];
      const askId = state === "ask" ? askIdForCard(d, people, c) : undefined;
      const part = parts.get(c.parent ?? NaN);
      return {
        ...{ id: c.id, title: c.title, who: (state === "ask" && asker(c)) || (c.assignee ?? "") },
        ...{ state, says: says(c, state, failed), after: comes(c) },
        ...(state === "ask" && { askId: askId ?? null }),
        ...(state === "run" && !works && { idle: true }),
        ...(failed ? { member: "broke" as const } : works && { member: "works" as const }),
        ...(part && { part: part.title, partId: part.id }),
        ...(state === "done" && { finished: c.result?.at ?? c.updated_at }),
        ...toldOf(c),
      };
    });
}

const pickHeld = (is: Held["is"], list: Omit<Held, "is" | "more">[]): Held | null =>
  list.length ? { is, ...list[0], more: list.length - 1 } : null;

type Asked = Omit<Held, "is" | "more">;

/** All that waits for the boss here. */
function askedOf(d: ZoneData, people: Zone["people"], known: Set<number>): Asked[] {
  const card = (c: Card, says: string, who: string) => ({
    ...{ says, who, at: known.has(c.id) ? c.id : null },
    since: c.open?.at ?? "",
  });
  // (a question somebody asked, and those that only stand on a card)
  const byCard = d.open
    .filter((c) => isAsking(c) && !personAt(people, c, "ask"))
    .map((c) => {
      const aid = askIdForCard(d, people, c);
      const by = aid !== undefined ? d.asks.find((a) => a.id === aid) : undefined;
      return {
        ...card(c, questionText(d, people, c), by?.sender ?? c.assignee ?? ""),
        askId: aid ?? null,
        ...(by && { since: by.created_at }),
      };
    })
    .filter((h) => !people.some(({ one }) => one.does === "ask" && one.name === h.who));
  const onTasks = new Set(d.open.filter((c) => isAsking(c) && known.has(c.id)).map((c) => askIdForCard(d, people, c)));
  // (a task with parts is not on the map, nor is a finished one, so a question it names is said on its own)
  const offMap = new Set(d.cards.filter((c) => !known.has(c.id) || c.status === "done").map((c) => c.asks));
  const byPeople = people
    .filter((p) => p.one.does === "ask")
    .flatMap(({ one, at }) => {
      const c = d.open.find((x) => (at !== null ? x.id === at : personAt(people, x, "ask")?.name === one.name));
      const aid = c && askIdForCard(d, people, c);
      // (not known which one is the task's: none of them is told apart from it)
      const free = c && aid === undefined ? [] : looseAsksBy(d, one.name);
      const offTasks = d.asks.filter((a) => a.sender === one.name && offMap.has(a.id));
      const loose = [...new Set([...offTasks, ...free])].filter((a) => !onTasks.has(a.id));
      const apart = loose.map((a) => ({
        says: questionOf(a),
        who: one.name,
        at: null,
        askId: a.id,
        since: a.created_at,
      }));
      if (!c && apart.length) return apart;
      const by = aid !== undefined ? d.asks.find((a) => a.id === aid) : undefined;
      const says = by ? questionOf(by) : c ? questionText(d, people, c) : saidByMember(d, one.name);
      return [{ says, who: one.name, at, askId: aid ?? null, since: one.since }, ...apart];
    });
  const list = [...byPeople, ...byCard].map((h) => ({
    ...h,
    says: h.says || (d.open.find((c) => c.id === h.at)?.title ?? ""),
  }));
  if (list.length) return list;
  // (the thread says that something waits, and what it is was not read yet; one that only stands still asks nothing)
  if (d.standing !== "asks" && !d.told) return [];
  const onlyAsk = d.asks.length === 1 ? d.asks[0] : undefined;
  const says = d.told ? asked(d.told.text) : d.asks[0] ? questionOf(d.asks[0]) : "";
  const who = d.told?.who ?? d.asks[0]?.sender ?? "";
  return [{ says, who, at: null, askId: onlyAsk ? onlyAsk.id : null, since: "" }];
}

/** A question that belongs to no task has a place of its own on the map, and whoever asks stands there. */
function looseSteps(thread: number, asked: Asked[], people: Zone["people"]): Job[] {
  return asked
    .filter((h) => h.at === null)
    .flatMap(({ says, who, askId }, i): Job[] => {
      if (i > 0 && askId == null) return [];
      const id = i === 0 ? askOf(thread) : nextAskOf(askId!);
      const by = people.find((p) => p.one.name === who);
      if (by && by.at === null) by.at = id;
      return [{ id, title: says, who, state: "ask", says: "", askId: askId ?? null, after: [] }];
    });
}

/** How many things wait for the boss: every open question, and every waiting task that names none. A task of
 *  somebody who also has questions no task names may be one of those, so it adds nothing while there are enough. */
function askCount(d: ZoneData, people: Zone["people"]): number {
  const waiting = d.open.filter(isAsking);
  const ids = new Set([...d.asks.map((a) => a.id), ...waiting.flatMap((c) => c.asks ?? [])]);
  const unnamed = new Map<string, number>();
  for (const c of waiting) {
    if (typeof c.asks === "number") continue;
    const who = personAt(people, c, "ask")?.name ?? c.assignee ?? "";
    unnamed.set(who, (unnamed.get(who) ?? 0) + 1);
  }
  // (who asks at no task, and the question was not read yet)
  for (const { one, at } of people)
    if (one.does === "ask" && at === null && !unnamed.has(one.name) && !d.asks.some((a) => a.sender === one.name))
      unnamed.set(one.name, 1);
  return [...unnamed].reduce((sum, [who, n]) => sum + Math.max(0, n - looseAsksBy(d, who).length), ids.size);
}

function zoneHeld(
  d: ZoneData,
  people: Zone["people"],
  broke: Set<string>,
  known: Set<number>,
  asked: Asked[],
): Held | null {
  const askedNow = pickHeld("ask", asked);
  // (several questions of one person at a task that names none of them stand there as one: all are counted)
  if (askedNow) return { ...askedNow, more: Math.max(asked.length, askCount(d, people)) - 1 };

  const error = (name: string) => brokeOff(d, name);
  const failed = failedOf(d.g) ?? "";
  const broken = people
    .filter((p) => p.one.does === "stuck" && broke.has(p.one.name))
    .map(({ one, at }) => ({ says: error(one.name), who: one.name, at, since: one.since }))
    .sort((a, b) => Number(b.who === failed) - Number(a.who === failed));
  const brokenHeld = pickHeld("failed", broken);
  if (brokenHeld) return d.cards.length > 0 && d.open.length === 0 ? { ...brokenHeld, over: true } : brokenHeld;

  const card = (c: Card, says: string, who: string) => ({
    ...{ says, who, at: known.has(c.id) ? c.id : null },
    since: c.open?.at ?? "",
  });
  const bad = d.open
    .filter(isProblem)
    .map((c) => card(c, line(c.open?.kind === "problem" ? (c.open.text ?? "") : ""), c.open?.by ?? c.assignee ?? ""));
  const badHeld = pickHeld("bad", bad);
  if (badHeld) return badHeld;

  if (d.standing === "stopped")
    return pickHeld("stopped", [{ says: "", who: d.g.work?.owner ?? "", at: null, since: d.g.work?.since ?? "" }]);
  if (d.standing === "working") return null;

  const waits = (d.g.work?.waiting_on ?? []).flatMap((id) => {
    const other = d.s.groups.find((x) => x.id === id);
    return other && !other.closed_at ? [threadTitle(other)] : [];
  });
  if (waits.length)
    return pickHeld("waits", [{ says: waits.join(", "), who: "", at: null, since: d.g.work?.since ?? "" }]);
  const handed = d.open.filter((c) => known.has(c.id) && isHanded(c)).map((c) => card(c, "", c.assignee ?? ""));
  return pickHeld("handed", handed);
}

function lastOf({ work, last_line: last }: Group): Zone["last"] {
  if (work?.note) return { who: "", text: line(work.note.text) };
  return last ? { who: last.who, text: line(last.text) } : null;
}

function zoneOf(g: Group, s: Read, forms: Record<string, string>): Zone {
  const home = g.project === undefined;
  const cards = without(s.cards[g.id] ?? [], (c) => !!c.dropped);
  const standing: Standing = g.work && !home ? standingOf(g, s.seen) : bare(g);
  const allFailed = failedTasks(s, g.id);
  const d: ZoneData = {
    g,
    s,
    forms,
    home,
    members: s.members[g.id] ?? [],
    asks: s.asks[g.id] ?? [],
    cards,
    open: cards.filter((c) => c.status !== "done"),
    leaves: cards.filter((c) => !c.children?.length),
    standing,
    told: standing === "quiet" ? g.work?.to_boss : undefined,
    failed: new Map(allFailed.filter((f) => !f.retry).map((f) => [f.member, f.card])),
    retrying: new Map(allFailed.filter((f) => !!f.retry).map((f) => [f.member, f.card])),
  };
  const { people, broke } = zonePeople(d);
  const known = new Set(d.leaves.map((c) => c.id));
  const steps = zoneSteps(d, people, known);
  const over = standing === "done";
  const asked = over ? [] : askedOf(d, people, known);
  const held = over ? null : zoneHeld(d, people, broke, known, asked);
  if (!home) steps.push(...looseSteps(g.id, asked, people));
  const work = steps.filter((x) => x.id > 0);
  return {
    ...{ id: g.id, name: threadTitle(g), standing, steps, people, front: people, held },
    ...{ done: work.filter((x) => x.state === "done").length, total: work.length },
    goal: home ? null : aimOf(g.work),
    last: lastOf(g),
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
export const line = (text: string) => text.split(/\r?\n/).map(words).find(Boolean) ?? "";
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
export const questionOf = (m: Message) => asked(m.ask?.prompt ?? m.text);

/** What is not to be done any more goes out of the plan: what waited for it waits for what it waited for. */
function without<T extends { id: number; after?: number[] }>(steps: T[], gone: (s: T) => boolean): T[] {
  if (!steps.some(gone)) return steps;
  const by = new Map(steps.map((s) => [s.id, s]));
  // (each task once: many dropped ones in a row name one another, and have countless ways through them)
  const through = (id: number, seen: Set<number>): number[] => {
    const s = by.get(id);
    if (!s || seen.has(id)) return [];
    seen.add(id);
    return gone(s) ? (s.after ?? []).flatMap((w) => through(w, seen)) : [id];
  };
  const kept = (s: T) => {
    const seen = new Set<number>();
    return { ...s, after: (s.after ?? []).flatMap((id) => through(id, seen)) };
  };
  return steps.filter((s) => !gone(s)).map(kept);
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
/** Of all that is said only this counts here, so that a message alone draws nothing again. */
const failedIn = (s: Read) => JSON.stringify(Object.keys(s.members).map((id) => failedTasks(s, Number(id))));
const sameRead = (a: Read, b: Read) =>
  PARTS.every((k) => a[k] === b[k]) && (a.messages === b.messages || failedIn(a) === failedIn(b));

/** Reads the space from the store: the same object while nothing in it changes. */
export function modelReader(project: number, forms: Record<string, string>) {
  let last: { of: Read; here: number | null; text: string; model: Model } | undefined;
  return (s: Read, here: number | null = null): Model => {
    if (last?.here === here && sameRead(last.of, s)) return last.model;
    const { groups, members, cards, liveRuns, asks, seen, messages } = s;
    const of = { groups, members, cards, liveRuns, asks, seen, messages };
    const model = modelOf(of, project, forms, here);
    const text = JSON.stringify(model);
    last = { of, here, text, model: last?.text === text ? last.model : model };
    return last.model;
  };
}

/** Reads who is held up in these threads, and why, by the same rule as the space; "" when nobody wrote it down. The keys
 *  are `personKey`s; the same object while nothing in it changes. */
export function stuckReader(threads: number[]) {
  let of: Read | undefined;
  let last: Record<string, string> = {};
  return (s: Read): Record<string, string> => {
    if (of && sameRead(of, s)) return last;
    const { groups, members, cards, liveRuns, asks, seen, messages } = s;
    of = { groups, members, cards, liveRuns, asks, seen, messages };
    const stuck: Record<string, string> = {};
    for (const g of groups.filter((g) => threads.includes(g.id))) {
      const { people, steps } = zoneOf(g, of, {});
      for (const { one, at } of people)
        if (one.does === "stuck") {
          const m = members[g.id].find((x) => x.name === one.name)!;
          const own = m.status === "error" ? line(failureWords(of, g.id, m)) : steps.find((x) => x.id === at)?.says;
          stuck[personKey(g.id, one.name)] = own ?? "";
        }
    }
    if (JSON.stringify(stuck) !== JSON.stringify(last)) last = stuck;
    return last;
  };
}

/** What somebody does right now. */
export interface Now {
  /** Null while they wait, or when their turn broke off. */
  kind: Action["kind"] | null;
  /** What that step is part of, when it tells. */
  deed: Deed | null;
  /** What they wait for, or why their turn broke off; empty while they work. */
  words: string;
}
/** The key of a person in a thread in what `nowReader` reads. */
export const personKey = liveKey;

/** Reads what everybody in the space does now. This changes with every step of theirs and moves nobody, so it is read
 *  apart from the model; the same object while nothing of it changes. `failed`: what stands there when nobody knows why a turn broke off. */
export function nowReader({ zones }: Model, failed: string) {
  const where = zones.flatMap((z) => z.people.map((p) => ({ thread: z.id, name: p.one.name, ...p })));
  // (whoever rests at their own task waits for nothing there, nor does anybody wait for the task they are at)
  const rests = (w: Waiting, one: One, at: number | null) =>
    w.kind === "card" && ((one.does === "free" && at !== null) || w.card === at);
  let of: Pick<Read, "members" | "messages"> | undefined;
  let last: { text: string; now: Record<string, Now> } | undefined;
  return (s: Pick<Read, "members" | "messages">): Record<string, Now> => {
    if (last && of?.members === s.members && of.messages === s.messages) return last.now;
    of = { members: s.members, messages: s.messages };
    const now: Record<string, Now> = {};
    for (const { thread, name, one, at } of where) {
      const m = s.members[thread]?.find((x) => x.name === name);
      if (!m) continue;
      const step = m.status === "working" ? currentAction(m) : null;
      const words =
        m.status === "error"
          ? m.retry
            ? triesAgainText(m.retry.at)
            : line(failureWords(s, thread, m)) || failed
          : m.status === "idle" && m.waiting && !rests(m.waiting, one, at)
            ? // (numbers of tasks say nothing in a picture)
              waitingText({ ...m.waiting, card: null }, m.waiting.kind === "card")
            : "";
      if (step || words) now[personKey(thread, name)] = { kind: step?.kind ?? null, deed: step && deedOf(step), words };
    }
    const text = JSON.stringify(now);
    if (last?.text !== text) last = { text, now };
    return last.now;
  };
}
