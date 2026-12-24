// Who is in a thread's room, and what they do there.
import { type Doing } from "../../design/figures";
import { type Member } from "../../lib/api";

/** How long somebody stays in the room after a turn there. */
export const LINGER = 30 * 60_000;

/** What a member does in this thread; null when it is not in the room: nothing to do here and no turn for a while. */
export function doing(m: Member, now: number): Doing | null {
  if (m.status === "working") return "work";
  if (m.status === "error") return "stuck";
  if (m.status === "idle" && m.waiting) return m.waiting.kind === "boss" ? "ask" : "wait";
  // (a daemon that does not say when: everybody is shown, nobody is wrongly away)
  if (m.last_turn_at === undefined) return "free";
  return m.last_turn_at !== null && now - Date.parse(m.last_turn_at) < LINGER ? "free" : null;
}
