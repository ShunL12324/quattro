// The work as the list shows it (TaskList.tsx): what waits for the boss, what is stuck, what came out since they last
// looked, then what is worked on and what comes next, the chat's own first and each thread's after it. Every task stands in one place only.
import { type Card, type Message } from "../../lib/api";
import { cardIndex, type CardStanding, cardStanding, stageOf, subtasks } from "../../lib/cards";
import { type LastRead, newResultOf } from "../../lib/newResult";

/** Something the boss is asked. Without `ask` its words are not known, only the task that waits. */
export interface Asked {
  thread: number;
  ask?: Message;
  card?: Card;
}
interface Stuck {
  card: Card;
  /** Its last turn failed; else somebody marked it as blocked. */
  failed: boolean;
}
export interface Entry {
  card: Card;
  /** Its subtasks that are still open and stand nowhere else, those in progress first. */
  kids: Card[];
  /** Its finished subtasks, and all of them. */
  done: number;
  all: number;
}
interface Part {
  thread: number;
  doing: Entry[];
  todo: Entry[];
}
export interface Arranged {
  asked: Asked[];
  stuck: Stuck[];
  /** Handed in since the boss last read, the latest first. Some are accepted by now, others still wait for that. */
  fresh: Card[];
  /** Of the chat itself (always there, also when it is empty), then of each thread that has open work. */
  parts: Part[];
}

/** Nothing of it has begun. */
export const isNext = ({ card, kids }: Pick<Entry, "card" | "kids">) =>
  card.status === "todo" && kids.every((k) => k.status === "todo");

/** The question of a task: the one it names, else the only one its member asked that no task names. */
function askOf(card: Card, asks: Message[], loose: Message[], rivals: Card[]): Message | undefined {
  if (card.asks != null) return asks.find((m) => m.id === card.asks);
  const own = loose.filter((m) => m.sender === card.assignee);
  return own.length === 1 && rivals.filter((c) => c.assignee === card.assignee).length === 1 ? own[0] : undefined;
}

/** `cards`: of the chat `home` and, where it is the Main thread, of its open threads. `failed`: the
 *  tasks whose last turn failed (lib/failed.ts). `read`: what the boss has read. */
export function arrange(
  home: number,
  cards: Card[],
  asks: Record<number, Message[]>,
  failed: ReadonlySet<number>,
  read: LastRead,
): Arranged {
  const index = cardIndex(cards);
  const how = new Map<Card, CardStanding>();
  for (const c of cards) how.set(c, cardStanding(c));
  // a parent has the flags of its subtasks: the subtask says it
  for (const c of cards) {
    const said = how.get(c)!;
    if ((said === "boss" || said === "stuck") && subtasks(c, cards).some((k) => how.get(k) === said))
      how.set(c, c.status === "todo" ? "todo" : "doing");
  }

  const threads = [...new Set([home, ...cards.map((c) => c.group_id), ...Object.keys(asks).map(Number)])];
  const asked = threads.flatMap((thread): Asked[] => {
    const open = asks[thread] ?? [];
    const mine = cards.filter((c) => c.group_id === thread && how.get(c) === "boss");
    const named = new Set(mine.map((c) => c.asks));
    const loose = open.filter((m) => !named.has(m.id));
    const rivals = mine.filter((c) => c.asks == null);
    const byAsk = new Map<number, Card>();
    const wordless: Asked[] = [];
    for (const card of mine) {
      const ask = askOf(card, open, loose, rivals);
      if (ask && !byAsk.has(ask.id)) byAsk.set(ask.id, card);
      else wordless.push({ thread, card });
    }
    return [...open.map((ask) => ({ thread, ask, card: byAsk.get(ask.id) })), ...wordless];
  });

  const isStuck = (c: Card) => how.get(c) === "stuck" || failed.has(c.id);
  const stuck = cards
    .filter(isStuck)
    .sort((a, b) => b.id - a.id)
    .map((card) => ({ card, failed: failed.has(card.id) }));

  const urgent = (c: Card) => how.get(c) === "boss" || isStuck(c);
  const results = new Map(cards.flatMap((c) => (urgent(c) ? [] : [[c, newResultOf(c, read)] as const])));
  const cameOut = (c: Card) => !!results.get(c);
  // (the result of the whole task says it for its finished parts)
  const told = (c: Card): boolean => {
    const parent = c.parent ? index.get(c.parent) : undefined;
    return !!parent && (cameOut(parent) || told(parent));
  };
  const at = (c: Card) => Date.parse(results.get(c)!.at) || 0;
  const fresh = cards
    .filter((c) => cameOut(c) && !(c.status === "done" && told(c)))
    .sort((a, b) => at(b) - at(a) || b.id - a.id);

  const above = (c: Card) => urgent(c) || cameOut(c);
  const isOpen = (c: Card) => c.status !== "done" && !above(c);
  const entry = (card: Card): Entry => {
    const kids = subtasks(card, cards);
    const open = kids.filter(isOpen);
    return {
      card,
      kids: [...open.filter((k) => k.status !== "todo"), ...open.filter((k) => k.status === "todo")],
      done: kids.filter((k) => stageOf(k) === "done").length,
      all: kids.filter((k) => stageOf(k) !== "dropped").length,
    };
  };
  const parts = new Map<number, Part>([[home, { thread: home, doing: [], todo: [] }]]);
  for (const card of cards) {
    const parent = card.parent ? index.get(card.parent) : undefined;
    // (a subtask stands under its parent, or by itself where that is not among what is in progress)
    if (!isOpen(card) || (parent && isOpen(parent))) continue;
    let part = parts.get(card.group_id);
    if (!part) parts.set(card.group_id, (part = { thread: card.group_id, doing: [], todo: [] }));
    const e = entry(card);
    part[isNext(e) ? "todo" : "doing"].push(e);
  }
  const waits = (e: Entry) => Number(!!e.card.waiting_on?.length);
  for (const { doing, todo } of parts.values()) {
    doing.sort((a, b) => b.card.id - a.card.id);
    // what can start comes before what waits
    todo.sort((a, b) => waits(a) - waits(b) || b.card.id - a.card.id);
  }
  const [own, ...rest] = [...parts.values()];
  rest.sort((a, b) => Number(!!b.doing.length) - Number(!!a.doing.length) || b.thread - a.thread);
  return { asked, stuck, fresh, parts: [own, ...rest] };
}
