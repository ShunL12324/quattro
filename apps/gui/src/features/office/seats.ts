// Who sits in a room, and what they do there.
import { type Doing } from "../../design/figures";
import { type Member } from "../../lib/api";
import { type Seated } from "./Room";

/** How long somebody stays in a thread's room of the Office page after a turn there. */
export const LINGER = 30 * 60_000;

/** What a member does in this thread; `free` when there is nothing to do here. */
export function doing(m: Member): Doing {
  if (m.status === "working") return "work";
  if (m.status === "error") return "stuck";
  if (m.status === "idle" && m.waiting) return m.waiting.kind === "boss" ? "ask" : "wait";
  return "free";
}

/** Is a member at this thread? On the Office page nobody sits in the rooms of all the others too. */
export function atThread(m: Member, now: number) {
  // (a daemon that does not say when: everybody is shown, nobody is wrongly away)
  if (doing(m) !== "free" || m.last_turn_at === undefined) return true;
  return m.last_turn_at !== null && now - Date.parse(m.last_turn_at) < LINGER;
}

/** The room beside the member list: the whole team is in it, as in the list, also when all of them rest. */
export const seatsOf = (members: Member[], forms: Record<string, string>): Seated[] =>
  members.map((m) => ({ name: m.name, figure: forms[m.name], doing: doing(m) }));
