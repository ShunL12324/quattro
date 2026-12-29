import type { Group, Shares, ThreadWork } from "./conversations";
import type { DaemonEvent } from "./events";
import type { Schedule } from "./schedules";

/** Another computer's groups share the app's group keys with this one's: theirs are negative. */
const HOST_SPAN = 1_000_000;
export const remoteKey = (host: number, id: number) => -(host * HOST_SPAN + id);
/** A project's thread that has not begun: the daemon does not know it yet, so what is asked for it is
 *  answered by its project (groupRef drops the fraction). `n`: 0 for the first, 1 for another beside it … */
export const draftKey = (project: number, n = 0) => project + Math.sign(project) * 2 ** -(n + 1);
/** Where a group key points: this computer (host null) or a paired one, and the id there. */
export function groupRef(key: number): { host: number | null; id: number } {
  if (key >= 0) return { host: null, id: Math.trunc(key) };
  return { host: Math.floor(-key / HOST_SPAN), id: Math.trunc(-key % HOST_SPAN) };
}
/** The key of group `id` as the computer of group `key` numbers it. */
export const sibling = (key: number, id: number) => {
  const { host } = groupRef(key);
  return host === null ? id : remoteKey(host, id);
};
export const isRemote = (key: number) => key < 0;

/** A paired computer's reply or event as the app keys it: every `group_id` becomes the app's key. */
export function relabel<T>(value: T, host: number): T {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, k === "group_id" && typeof x === "number" ? remoteKey(host, x) : walk(x)]),
    );
  };
  return walk(value) as T;
}
const remoteShares = (shares: Shares[], host: number): Shares[] =>
  shares.map((s) => ({ ...s, threads: [remoteKey(host, s.threads[0]), remoteKey(host, s.threads[1])] }));
/** What a paired computer's thread waits for, by the app's keys (a card's `waiting_on` are cards: they stay). */
export const remoteWork = (work: ThreadWork, host: number): ThreadWork => ({
  ...work,
  after: work.after.map((id) => remoteKey(host, id)),
  waiting_on: work.waiting_on.map((id) => remoteKey(host, id)),
});
/** A paired computer's group as the app keys it. */
export const remoteGroup = (g: Group, host: number): Group => ({
  ...g,
  id: remoteKey(host, g.id),
  host,
  ...(g.project !== undefined && { project: remoteKey(host, g.project) }),
  ...(g.shares && { shares: remoteShares(g.shares, host) }),
  ...(g.work && { work: remoteWork(g.work, host) }),
  ...(g.origin && { origin: { ...g.origin, thread: remoteKey(host, g.origin.thread) } }),
  ...(g.merged_into != null && { merged_into: remoteKey(host, g.merged_into) }),
  ...(g.merging_into != null && { merging_into: remoteKey(host, g.merging_into) }),
});
/** A paired computer's schedule as the app keys it. */
export const remoteSchedule = (s: Schedule, host: number): Schedule => ({
  ...s,
  group_id: remoteKey(host, s.group_id),
  project_id: remoteKey(host, s.project_id),
});
/** A paired computer's event as the app keys it. */
export function remoteEvent(e: DaemonEvent, host: number): DaemonEvent {
  if (e.kind === "group") return { kind: "group", group: remoteGroup(e.group, host) };
  const event = relabel(e, host);
  if (event.kind === "shares") return { ...event, shares: remoteShares(event.shares, host) };
  if (event.kind === "work") return { ...event, work: remoteWork(event.work, host) };
  return event;
}
