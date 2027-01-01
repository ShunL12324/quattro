import type { Card, Group, GroupRetrying, Member, Message, Run } from "../api";
import { updatesLastAt } from "../model/messages";
import type { State } from "./state";

/** The key of a member's running turn in `liveRuns`. */
export const liveKey = (groupId: number, member: string) => `${groupId}:${member}`;

/** liveRuns with a run in it while it runs, and without it once it ended. */
export function withRun(runs: Record<string, Run>, run: Run): Record<string, Run> {
  const key = liveKey(run.group_id, run.member);
  if (run.status === "running") return { ...runs, [key]: run };
  if (runs[key]?.id !== run.id) return runs;
  const { [key]: _ended, ...rest } = runs;
  return rest;
}

/** Replaces or inserts by id, keeping id order. */
export function upsert<T extends { id: number }>(list: T[] = [], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i >= 0) return list.map((x) => (x.id === item.id ? { ...x, ...item } : x));
  return [...list, item].sort((a, b) => a.id - b.id);
}

/** A group as the daemon has it now: what it leaves out of the group is not so any more (a thread open again). */
export const whole = (g: Group): Group => ({
  closed_at: undefined,
  result: undefined,
  merged_into: undefined,
  merging_into: undefined,
  ...g,
});

/** The cards as read, each done one with the body it was already given (the list leaves them out). */
export function keepBodies(before: Card[] = [], read: Card[]) {
  const known = new Map(before.filter((c) => !c.body_left_out).map((c) => [c.id, c]));
  return read.map((c) => {
    const had = c.body_left_out ? known.get(c.id) : undefined;
    return had?.updated_at === c.updated_at ? { ...c, body: had.body, body_left_out: false } : c;
  });
}

export const sortMembers = (list: Member[]) =>
  [...list].sort((a, b) => Number(b.is_lead) - Number(a.is_lead) || a.id - b.id);

/** Keep recruitments, edits and dismissals that arrived while the roster was being read. */
export function readMembers(read: Member[], before: Member[] = [], now: Member[] = []) {
  const was = new Map(before.map((m) => [m.id, m]));
  const result = new Map(read.map((m) => [m.id, m]));
  for (const m of now) {
    if (m !== was.get(m.id)) result.set(m.id, m);
    was.delete(m.id);
  }
  for (const id of was.keys()) result.delete(id);
  return sortMembers([...result.values()]);
}

// A paired computer can keep the whole list waiting. Keep fields updated by events during
// that wait, while still taking changes to other fields that we missed while disconnected.
function keepUpdates(read: Group, before: Group | undefined, now: Group) {
  if (now === before) return read;
  const changed = (Object.keys(now) as (keyof Group)[]).filter((key) => now[key] !== before?.[key]);
  return { ...read, ...Object.fromEntries(changed.map((key) => [key, now[key]])) };
}

export function reconcileGroups(read: Group[], before: Group[], currentGroups: Group[]) {
  const was = new Map(before.map((g) => [g.id, g]));
  const now = new Map(currentGroups.map((g) => [g.id, g]));
  const groups: Group[] = [];
  for (const g of read) {
    const current = now.get(g.id);
    if (current) groups.push(keepUpdates(g, was.get(g.id), current));
    else if (!was.has(g.id)) groups.push(g);
    now.delete(g.id);
  }
  // Threads created during the request are absent from the response. Keep drafts with their project.
  for (const g of now.values()) if (!g.draft && !was.has(g.id)) groups.push(g);
  for (const g of now.values()) if (g.draft && groups.some((p) => p.id === g.project)) groups.push(g);
  return groups;
}

/** Keeps what the thread list says of a group up to date between two reads of the list. The same list
 *  while that says nothing new: a member's step draws no group again. */
export function listed(groups: Group[], id: number, patch: (g: Group) => Partial<Group>) {
  const g = groups.find((x) => x.id === id);
  if (!g) return groups;
  const next = { ...g, ...patch(g) };
  return (Object.keys(next) as (keyof Group)[]).every((k) => next[k] === g[k])
    ? groups
    : groups.map((x) => (x === g ? next : x));
}

export function mergeMessages(current: Message[] = [], incoming: Message[]) {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

/** The list's last line and its time after `m` (words said while working do not count as a message). */
export const lineOf = (m: Message, g: Group): Partial<Group> => ({
  last_line: { who: m.sender, text: m.text },
  last_at: updatesLastAt(m) ? m.created_at : g.last_at,
});
export const withName = (list: string[] = [], name: string, on: boolean) =>
  list.includes(name) === on ? list : on ? [...list, name] : list.filter((n) => n !== name);

export function withRetrying(list: GroupRetrying[] = [], name: string, at: string | null): GroupRetrying[] {
  const i = list.findIndex((r) => r.name === name);
  if (at === null) return i < 0 ? list : list.filter((r) => r.name !== name);
  if (i >= 0) return list[i].at === at ? list : list.map((r) => (r.name === name ? { name, at } : r));
  return [...list, { name, at }];
}

/** Waits for something other than the boss (what waits for the boss is counted on its own). */
export const waitsOn = (m: Member) => m.status !== "working" && !!m.waiting && m.waiting.kind !== "boss";

export const without = (list: Message[] = [], m: Message) => list.filter((x) => x.id !== m.id);
/** With a message, new or changed. One that comes in is nearly always the newest: added at the end, however
 *  long the chat. */
const withMessage = (list: Message[] = [], m: Message) =>
  list.length && list[list.length - 1].id < m.id ? [...list, m] : upsert(list, m);
/** Takes in a message from the daemon; `mine`: the row shown for it until now, which it takes over. */
export function arrived(s: State, id: number, m: Message, mine?: Message): Pick<State, "messages" | "sending"> {
  return {
    messages: { ...s.messages, [id]: withMessage(s.messages[id], mine ? { ...m, local: mine.id } : m) },
    sending: mine ? { ...s.sending, [id]: without(s.sending[id], mine) } : s.sending,
  };
}
