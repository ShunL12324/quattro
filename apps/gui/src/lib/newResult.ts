// What came out since the boss last read: one test for a task and for a thread.
import type { Card, Group } from "./api";

/** The last message the boss has seen in each group. */
export type Seen = Record<number, number>;

/** A closing leaves no message in its thread, so which one the boss has read is kept by its time. That time is only
 *  ever compared with others of the same computer: a paired one may have another clock. */
export interface Closings {
  /** By computer (0: this one): what was closed up to then is no news. Taken when its threads are first listed. */
  since: Record<number, string>;
  /** By thread: the closing that was read. */
  read: Record<number, string>;
}

/** What the boss has read (the store's `lastRead`: in the open chat, as it was when they came to it). */
export interface LastRead {
  seen: Seen;
  closings: Closings;
}

export interface NewResult {
  text: string;
  at: string;
}

const time = (at: string | undefined) => (at && Date.parse(at)) || 0;
const hostOf = (g: Group) => g.host ?? 0;

/** The result of a task or a thread that the boss has not read: handed in by a member, or what a thread was closed
 *  with. Other unread messages are none, and a thread merged into another goes on there. */
export function newResultOf(it: Card | Group, read: LastRead): NewResult | undefined {
  if ("group_id" in it) {
    const done = it.result;
    const chat = done?.group_id ?? it.group_id;
    return done && done.by !== "boss" && done.message > (read.seen[chat] ?? 0) ? done : undefined;
  }
  if (it.closed_at) {
    const { since, read: closings } = read.closings;
    const known = since[hostOf(it)];
    const fresh = known !== undefined && time(it.closed_at) > time(known) && closings[it.id] !== it.closed_at;
    return fresh && it.result && it.merged_into == null ? { text: it.result, at: it.closed_at } : undefined;
  }
  const reached = it.work?.reached;
  return reached && reached.by !== "boss" && reached.message > (read.seen[it.id] ?? 0) ? reached : undefined;
}

/** What was closed on a computer before its threads were first listed is no news. `hosts`: the computers that
 *  `groups` are the whole list of. */
export function firstListed(closings: Closings, groups: Group[], hosts: number[]): Closings {
  const fresh = hosts.filter((host) => closings.since[host] === undefined);
  if (!fresh.length) return closings;
  const last = (host: number) =>
    groups
      .filter((g) => hostOf(g) === host && g.closed_at)
      .reduce((at, g) => (time(g.closed_at!) > time(at) ? g.closed_at! : at), "");
  return { ...closings, since: { ...closings.since, ...Object.fromEntries(fresh.map((host) => [host, last(host)])) } };
}
