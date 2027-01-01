import type { Card, Group, Member, Message, Run } from "./api";
import type { RetryingMember } from "./store/state";

/** The parts of the app's state a member's name is written in. */
interface Named {
  groups: Group[];
  members: Record<number, Member[]>;
  messages: Record<number, Message[]>;
  asks: Record<number, Message[]>;
  cards: Record<number, Card[]>;
  liveRuns: Record<string, Run>;
  retrying?: Record<string, RetryingMember>;
  member: { name: string; group: number } | null;
}

/** A member of a chat has another name: what the app holds of that chat, with the new one (texts stay
 *  as they were written, as in the daemon's store/names.rs). */
export function renamed(s: Named, id: number, from: string, to: string): Partial<Named> {
  const now = <T extends string | null>(n: T) => (n === from ? to : n);
  const selected = s.member;
  const inDraft = selected && s.groups.some((g) => g.id === selected.group && g.draft && g.project === id);
  const spoken = (list?: Message[]) =>
    list?.map((m) =>
      m.sender === from || m.mentions.includes(from)
        ? { ...m, sender: now(m.sender), mentions: m.mentions.map(now) }
        : m,
    );
  const within = <T>(all: Record<number, T[]>, change: (list?: T[]) => T[] | undefined) => {
    const list = change(all[id]);
    return list ? { ...all, [id]: list } : all;
  };
  return {
    groups: s.groups.map((g) =>
      g.id === id
        ? {
            ...g,
            at_work: g.at_work?.map(now),
            waited_for: g.waited_for?.map(now),
            failed: g.failed?.map(now),
            retrying: g.retrying?.map((r) => (r.name === from ? { ...r, name: to } : r)),
            stopped: g.stopped?.map(now),
            work: g.work && {
              ...g.work,
              owner: now(g.work.owner),
              holders: g.work.holders?.map(now),
              to_boss: g.work.to_boss && { ...g.work.to_boss, who: now(g.work.to_boss.who) },
            },
            last_line: g.last_line && { ...g.last_line, who: now(g.last_line.who) },
          }
        : g,
    ),
    members: within(s.members, (list) => list?.map((m) => (m.name === from ? { ...m, name: to } : m))),
    messages: within(s.messages, spoken),
    asks: within(s.asks, spoken),
    cards: within(s.cards, (list) =>
      list?.map((c) =>
        c.assignee === from || c.created_by === from
          ? { ...c, assignee: now(c.assignee), created_by: now(c.created_by) }
          : c,
      ),
    ),
    liveRuns: Object.fromEntries(
      Object.entries(s.liveRuns).map(([key, run]) =>
        run.group_id === id && run.member === from ? [`${id}:${to}`, { ...run, member: to }] : [key, run],
      ),
    ),
    ...(s.retrying
      ? {
          retrying: Object.fromEntries(
            Object.entries(s.retrying).map(([key, entry]) =>
              key === `${id}:${from}` ? [`${id}:${to}`, entry] : [key, entry],
            ),
          ),
        }
      : {}),
    member: selected && (selected.group === id || inDraft) ? { ...selected, name: now(selected.name) } : selected,
  };
}

/** Stable React key for MemberWindow: follows a member across renames by id, distinct per group and person. */
export function memberWindowKey(
  member: { name: string; group: number },
  members?: Pick<Member, "id" | "name">[],
): string {
  const id = members?.find((m) => m.name === member.name)?.id;
  return id !== undefined ? `${member.group}:id:${id}` : `${member.group}:name:${member.name}`;
}
