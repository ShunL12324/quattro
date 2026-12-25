// What really happened in a room that its people act out: a message to a colleague, work handed in. Coming and going
// follows from who is in the room.
import { type DaemonEvent, type Member } from "../../../lib/api";

export interface Act {
  what: "discuss" | "hand";
  who: string;
  /** Whom they call, or go to. */
  to: string[];
}

/** What an event of the daemon lets somebody do; null for all the others. */
export function actOf(e: DaemonEvent, members: Record<number, Member[] | undefined>): Act | null {
  const isMember = (name: string) => !!members[e.kind === "message" ? e.group_id : -1]?.some((m) => m.name === name);
  if (e.kind === "message") {
    const { sender, mentions, kind } = e.message;
    if (kind !== "chat" || !isMember(sender)) return null;
    const to = [...new Set(mentions)].filter((name) => name !== sender && isMember(name));
    return to.length ? { what: "discuss", who: sender, to } : null;
  }
  if (e.kind === "handed_back") {
    const lead = members[e.group_id]?.find((m) => m.is_lead);
    return lead ? { what: "hand", who: e.member, to: [lead.name] } : null;
  }
  return null;
}

const rooms = new Map<number, Set<(act: Act) => void>>();

/** Calls `hear` for what happens in a room from now on. Returns what stops it. */
export function onAct(room: number, hear: (act: Act) => void): () => void {
  const all = rooms.get(room) ?? new Set();
  rooms.set(room, all.add(hear));
  return () => {
    all.delete(hear);
    if (!all.size) rooms.delete(room);
  };
}

/** Passes an event on to the rooms that show it (most often none: this costs a look-up). */
export function tellRoom(e: DaemonEvent, members: Record<number, Member[] | undefined>) {
  const hearing = "group_id" in e && rooms.get(e.group_id);
  if (!hearing) return;
  const act = actOf(e, members);
  if (act) for (const hear of hearing) hear(act);
}
