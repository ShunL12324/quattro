// What a member does in a thread, and whether they are at it.
import { type Member } from "../../lib/api";

/** What somebody does. `free`: nothing to do right now. */
type Doing = "work" | "ask" | "stuck" | "wait" | "free";

/** How long somebody stays with a thread after a turn there. */
export const LINGER = 30 * 60_000;

/** What a member does in this thread; `free` when there is nothing to do here. */
export function doing(m: Member): Doing {
  if (m.status === "working") return "work";
  if (m.status === "error") return m.retry ? "wait" : "stuck";
  if (m.status === "idle" && m.waiting) return m.waiting.kind === "boss" ? "ask" : "wait";
  return "free";
}

/** Is a member at this thread? Nobody is at all the others too. */
export function atThread(m: Member, now: number) {
  // (a daemon that does not say when: everybody is shown, nobody is wrongly away)
  if (doing(m) !== "free" || m.last_turn_at === undefined) return true;
  return m.last_turn_at !== null && now - Date.parse(m.last_turn_at) < LINGER;
}
