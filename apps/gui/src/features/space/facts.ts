// What the Members view says, read from the store: who works on what, how far each thread is, what is stuck and why,
// and what waits for the boss. Only what the daemon really knows; where a fact is missing its text is "".
import type { Action, Card, Group, Member, Message, Run } from "../../lib/api";
import { liveKey } from "../../lib/store";
import { failedOf, type Seen, type Standing, standingOf, threadTitle } from "../../lib/threads";
import { floorThreads } from "../office/band/who";
import { currentAction, subject, waitingText } from "../runs/format";
import { doing } from "../office/seats";

/** `run`: somebody is at work on it now. `begun`: in progress, but nobody is at it. `next`: it can start. `later`: it
 *  waits for other tasks. */
export type Is = "done" | "run" | "begun" | "ask" | "stuck" | "handed" | "next" | "later";
export interface Task {
  id: number;
  title: string;
  /** Who has it; "" when nobody has. */
  who: string;
  is: Is;
  /** Why it is stuck, or what it asks the boss, in one line. */
  why: string;
  /** The tasks it comes after, finished ones too. */
  after: number[];
  /** How many tasks come before it, one after the other: equal ones can go at the same time. */
  rank: number;
  /** The task it is a part of. */
  part?: string;
}

/** `hand`: what they did is handed in and not accepted yet. `rest`: the task is theirs, and they do nothing now. */
export type Does = "work" | "ask" | "stuck" | "wait" | "hand" | "rest";
export interface Person {
  name: string;
  figure: string;
  does: Does;
  /** The task they stand at, never a finished one; null: in the thread, without a task of their own. */
  at: number | null;
  /** Since when they do that; "" when nobody knows. */
  since: string;
}

export interface Held {
  /** `ask`: waits for the boss. `failed`: a member's turn broke off. `stuck`: a task somebody reported. `stopped`:
   *  somebody stopped it. `thread`: it waits for other threads (`Track.waits`). `handed`: nobody accepted it yet. */
  kind: "ask" | "failed" | "stuck" | "stopped" | "thread" | "handed";
  /** In their own words, one line. */
  text: string;
  who: string;
  task: number | null;
  since: string;
  /** How many others of this kind there are. */
  more: number;
}

/** How much a track needs the boss's eye, and so its place: the first ones on top. */
export const LEVELS = ["boss", "stuck", "work", "rest"] as const;
export interface Track {
  id: number;
  name: string;
  /** How it stands, by the same rule as in the thread list. */
  standing: Standing;
  level: (typeof LEVELS)[number];
  /** What is to come out of it; "" until somebody said so. */
  goal: string;
  /** Who answers for it. */
  owner: string;
  /** Always as many as there are `tasks`, and finished ones among them. */
  done: number;
  total: number;
  /** From left to right: the finished ones, what goes on now, what can start, what comes later. */
  tasks: Task[];
  people: Person[];
  /** What holds it up; null when nothing does. */
  held: Held | null;
  /** The unfinished threads it waits for. */
  waits: { id: number; name: string }[];
}
export interface Facts {
  /** What needs the boss first; among equals the newest thread first, so that no message moves one. */
  tracks: Track[];
  /** Headquarters: who is at work there, and only the tasks in progress. */
  home: Track | null;
}

export interface Read {
  groups: Group[];
  members: Record<number, Member[]>;
  cards: Record<number, Card[]>;
  liveRuns: Record<string, Run>;
  /** The open questions to the boss, as far as they are read (`actions.loadAsks`). */
  asks: Record<number, Message[]>;
  seen: Seen;
}

export function factsOf(s: Read, project: number, forms: Record<string, string>, here: number | null): Facts {
  const threads = floorThreads(s.groups, project, here);
  const all = threads.map((g) => trackOf(g, s, forms));
  // everybody is where they do something; only who does nothing anywhere rests at their task
  const strength = (p: Person) => (p.does === "rest" || p.does === "hand" ? 0 : p.does === "wait" ? 1 : 2);
  const most = new Map<string, number>();
  for (const t of all) for (const p of t.people) most.set(p.name, Math.max(most.get(p.name) ?? 0, strength(p)));
  for (const t of all) t.people = t.people.filter((p) => strength(p) === most.get(p.name));

  const born = new Map(threads.map((g) => [g.id, Date.parse(g.created_at)]));
  return {
    home: all.find((t) => t.id === project) ?? null,
    tracks: all
      .filter((t) => t.id !== project)
      .sort(
        (a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || born.get(b.id)! - born.get(a.id)! || b.id - a.id,
      ),
  };
}

function trackOf(g: Group, s: Read, forms: Record<string, string>): Track {
  const home = g.project === undefined;
  const members = s.members[g.id] ?? [];
  const asks = s.asks[g.id] ?? [];
  const cards = without(s.cards[g.id] ?? [], (c) => !!c.dropped);
  const open = cards.filter((c) => c.status !== "done");
  const leaves = cards.filter((c) => !c.children?.length);
  const standing: Standing = g.work && !home ? standingOf(g, s.seen) : bare(g);
  const told = standing === "quiet" ? g.work?.to_boss : undefined;

  // everybody at their task
  const people: Person[] = [];
  for (const m of members) {
    const own = leaves
      .filter((c) => c.assignee === m.name && c.status === "doing")
      .sort((a, b) => Number(isHanded(a)) - Number(isHanded(b)) || b.updated_at.localeCompare(a.updated_at));
    const person = (does: Does, at: number | null | undefined, since?: string | null) =>
      people.push({ name: m.name, figure: forms[m.name] ?? m.name, does, at: at ?? null, since: since ?? "" });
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
    else if (m.waiting?.kind === "review") person("hand", leaf(m.waiting.card) ?? own[0]?.id, m.waiting.since);
    else if (now === "wait") {
      // (`card` is what they wait for: they stand at their own task that waits for it)
      const for_ = m.waiting!.kind === "card" ? m.waiting!.card : null;
      const by = leaves.filter((c) => c.assignee === m.name && c.status !== "done" && c.waiting_on?.includes(for_!));
      person("wait", (by.find((c) => c.status === "doing") ?? by[0] ?? own[0])?.id, m.waiting!.since);
    } else if (own.length && !home) {
      const handed = isHanded(own[0]);
      const asked = own[0].open?.kind === "question" && own[0].open.by === m.name;
      person(handed ? "hand" : asked ? "wait" : "rest", own[0].id, handed || asked ? own[0].open!.at : null);
    }
  }

  const at = (c: Card, does: Does) => people.find((p) => p.at === c.id && p.does === does);
  const asking = (c: Card) => !!c.asks || c.flags.includes("needs") || !!at(c, "ask");
  const problem = (c: Card) =>
    !asking(c) && !at(c, "work") && (c.open?.kind === "problem" || c.flags.includes("blocked"));
  const error = (name: string) => line(members.find((m) => m.name === name)?.activity ?? "");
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
  const finished = new Set(leaves.filter((c) => c.status === "done").map((c) => c.id));
  const tasks = leaves.map((c): Task => {
    const after = comes(c);
    const failed = at(c, "stuck");
    const is: Is = finished.has(c.id)
      ? "done"
      : asking(c)
        ? "ask"
        : at(c, "work")
          ? "run"
          : failed || problem(c)
            ? "stuck"
            : isHanded(c)
              ? "handed"
              : c.status === "doing"
                ? "begun"
                : after.every((id) => finished.has(id))
                  ? "next"
                  : "later";
    const why =
      is === "ask" ? question(c) : is === "stuck" ? (failed && error(failed.name)) || line(c.open?.text ?? "") : "";
    const part = parts.get(c.parent ?? NaN)?.title;
    return { id: c.id, title: c.title, who: c.assignee ?? "", is, why, after, rank: 0, ...(part && { part }) };
  });
  rank(tasks);
  const updated = new Map(leaves.map((c) => [c.id, c.updated_at]));
  tasks.sort(
    (a, b) =>
      ORDER[a.is] - ORDER[b.is] ||
      (a.is === "done" ? updated.get(a.id)!.localeCompare(updated.get(b.id)!) : a.rank - b.rank) ||
      a.id - b.id,
  );

  const waits = (g.work?.waiting_on ?? []).flatMap((id) => {
    const other = s.groups.find((x) => x.id === id);
    return other && !other.closed_at ? [{ id, name: threadTitle(other) }] : [];
  });
  const heldBy = (): Held | null => {
    const held = (kind: Held["kind"], list: Omit<Held, "kind" | "more">[]): Held | null =>
      list.length ? { kind, ...list[0], more: list.length - 1 } : null;
    const card = (c: Card, text: string, who: string) => ({
      ...{ text, who, task: known.has(c.id) ? c.id : null },
      since: c.open?.at ?? "",
    });
    const byPerson = (does: Does, text: (name: string) => string) =>
      people
        .filter((p) => p.does === does)
        .map((p) => ({ text: text(p.name), who: p.name, task: p.at, since: p.since }));
    // (a question somebody asked, and those that only stand on a card)
    const byCard = open
      .filter((c) => asking(c) && !at(c, "ask"))
      .map((c) => {
        const by = asks.find((a) => a.id === c.asks);
        return { ...card(c, question(c), by?.sender ?? c.assignee ?? ""), ...(by && { since: by.created_at }) };
      })
      .filter((h) => !people.some((p) => p.does === "ask" && p.name === h.who));
    const people_ = byPerson("ask", (name) => {
      const by = asks.find((a) => a.sender === name);
      const c = open.find((c) => at(c, "ask")?.name === name);
      return by ? questionOf(by) : c ? question(c) : saidBy(name);
    });
    const failed = failedOf(g) ?? "";
    return (
      held("ask", [...people_, ...byCard]) ??
      // (the thread says that something waits, and what it is was not read yet)
      (standing === "asks" || standing === "quiet"
        ? held("ask", [
            {
              text: told ? asked(told.text) : asks[0] ? questionOf(asks[0]) : "",
              who: told?.who ?? asks[0]?.sender ?? "",
              task: null,
              since: "",
            },
          ])
        : null) ??
      held(
        "failed",
        byPerson("stuck", error).sort((a, b) => Number(b.who === failed) - Number(a.who === failed)),
      ) ??
      held(
        "stuck",
        open
          .filter(problem)
          .map((c) =>
            card(c, line(c.open?.kind === "problem" ? (c.open.text ?? "") : ""), c.open?.by ?? c.assignee ?? ""),
          ),
      ) ??
      (standing === "stopped"
        ? held("stopped", [{ text: "", who: g.work?.owner ?? "", task: null, since: g.work?.since ?? "" }])
        : null) ??
      (waits.length && standing !== "working"
        ? held("thread", [
            { text: waits.map((w) => w.name).join(", "), who: "", task: null, since: g.work?.since ?? "" },
          ])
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
  const level =
    held?.kind === "ask"
      ? "boss"
      : held && ["failed", "stuck", "stopped"].includes(held.kind)
        ? "stuck"
        : standing === "working"
          ? "work"
          : "rest";
  const shown = home ? tasks.filter((t) => !["done", "next", "later"].includes(t.is)) : tasks;
  return {
    ...{ id: g.id, name: threadTitle(g), standing, level, goal: g.work?.goal ?? "" },
    owner: g.work?.owner ?? members.find((m) => m.is_lead)?.name ?? "",
    ...{ done: shown.filter((t) => t.is === "done").length, total: shown.length, tasks: shown },
    ...{ people, held, waits },
  };
}

const ORDER: Record<Is, number> = { done: 0, ask: 1, stuck: 1, handed: 1, run: 1, begun: 1, next: 2, later: 3 };
const before = (c: Card) => c.after ?? c.waiting_on ?? [];
const isHanded = (c: Card) => c.open?.kind === "finished";
/** How Headquarters stands, or a talk of an older daemon that says no more. */
const bare = (g: Group): Standing =>
  g.closed_at ? "done" : g.waiting ? "asks" : g.at_work?.length ? "working" : g.waited_for?.length ? "waits" : "idle";

/** How many tasks come before each, along the longest way. (Of two that wait for each other one goes first.) */
function rank(tasks: Task[]) {
  const by = new Map(tasks.map((t) => [t.id, t]));
  const known = new Map<number, number>();
  const of = (id: number): number => {
    const had = known.get(id);
    if (had !== undefined) return had;
    known.set(id, 0);
    const r = Math.max(0, ...by.get(id)!.after.map((a) => of(a) + 1));
    known.set(id, r);
    return r;
  };
  for (const t of tasks) t.rank = of(t.id);
}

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

/** Without the marks of a chat message. */
const plain = (text: string) =>
  text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .replace(/^\s*(#+|[-*>]|\d+\.)\s+/gm, "")
    .replace(/^\s*(@[\w-]+[\s,:，：]*)+/gm, "");
/** The first line somebody wrote. */
function line(text: string) {
  return (
    plain(text)
      .split(/\r?\n/)
      .map((l) => l.replace(/\s+/g, " ").trim())
      .find(Boolean) ?? ""
  );
}
/** The question in what somebody wrote to the boss: its first sentence with a question mark, else the first line. */
function asked(text: string) {
  const sentences = plain(text)
    .split(/\r?\n/)
    .flatMap((l) => l.match(/.+?(?:[.!?](?=\s|$)|[。！？]|$)/g) ?? []);
  return (
    sentences
      .find((x) => /[?？]\s*$/.test(x))
      ?.replace(/\s+/g, " ")
      .trim() ?? line(text)
  );
}
const questionOf = (m: Message) => asked(m.ask?.prompt ?? m.text);

const PARTS = ["groups", "members", "cards", "liveRuns", "asks", "seen"] as const;

/** Reads the facts from the store. While nothing in them changes it is the same object, and so is every track that
 *  stayed as it was. */
export function factsReader(project: number, forms: Record<string, string>, here: number | null) {
  let of: Read | undefined;
  let last: Facts | undefined;
  let texts = new Map<number, string>();
  return (s: Read): Facts => {
    if (last && PARTS.every((k) => of![k] === s[k])) return last;
    of = Object.fromEntries(PARTS.map((k) => [k, s[k]])) as unknown as Read;
    const next = factsOf(of, project, forms, here);
    const now = new Map<number, string>();
    const was = new Map([last?.home, ...(last?.tracks ?? [])].flatMap((t) => (t ? [[t.id, t] as const] : [])));
    const same = (t: Track) => {
      const text = JSON.stringify(t);
      now.set(t.id, text);
      return texts.get(t.id) === text ? was.get(t.id)! : t;
    };
    const home = next.home && same(next.home);
    const tracks = next.tracks.map(same);
    texts = now;
    if (last?.home !== home || last.tracks.length !== tracks.length || tracks.some((t, i) => t !== last!.tracks[i]))
      last = { home, tracks };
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

/** Reads what everybody in the facts does now. This changes with every step of theirs and moves nobody, so it is read
 *  apart from the facts; the same object while no word of it changes. `verb`: the word for a kind of step. */
export function nowReader({ home, tracks }: Facts, verb: (kind: Action["kind"]) => string) {
  const where = [...(home ? [home] : []), ...tracks].flatMap((t) => t.people.map((p) => [t.id, p.name] as const));
  let of: Read["members"] | undefined;
  let last: { text: string; now: Record<string, Now> } | undefined;
  return (s: Pick<Read, "members">): Record<string, Now> => {
    if (last && of === s.members) return last.now;
    of = s.members;
    const now: Record<string, Now> = {};
    for (const [thread, name] of where) {
      const m = s.members[thread]?.find((x) => x.name === name);
      if (!m) continue;
      const step = m.status === "working" ? currentAction(m) : null;
      const words = step
        ? `${verb(step.kind)} ${subject(step, true)}`.trim()
        : m.status === "error"
          ? line(m.activity)
          : m.status === "idle" && m.waiting
            ? waitingText(m.waiting)
            : "";
      if (words) now[personKey(thread, name)] = { kind: step?.kind ?? null, words };
    }
    const text = JSON.stringify(now);
    if (last?.text !== text) last = { text, now };
    return last.now;
  };
}
