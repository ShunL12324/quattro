// Who has a line in the member list, in which order, and who is behind the line at the end.
import { type Member } from "../../lib/api";

export interface Rows {
  busy: Member[];
  rest: Member[];
}

const REST = 4;
/** Is this member held up: by a blocked task, or because their turn broke off? */
type Stuck = (m: Member) => boolean;
/** Who needs the boss first, then who is stuck, those at work (or trying again), those at rest last. */
function rankOf(m: Member, stuck: Stuck, retrying?: Stuck) {
  if (retrying?.(m)) return 2;
  if ((m.status === "error" && !m.retry) || stuck(m)) return 1;
  if (m.status === "working") return 2;
  if (m.status === "error" && m.retry) return 3;
  if (m.status === "idle" && m.waiting) return m.waiting.kind === "boss" ? 0 : 3;
  return REST;
}

/** The whole project: each at the seat, in Headquarters or a thread, where something happens. */
export function projectRows(team: Member[], seats: Member[], stuck: Stuck, retrying?: Stuck): Rows {
  const rank = (m: Member) => rankOf(m, stuck, retrying);
  const all = team.map((m) => seats.reduce((best, s) => (s.name === m.name && rank(s) < rank(best) ? s : best), m));
  return {
    busy: all.filter((m) => rank(m) < REST).sort((a, b) => rank(a) - rank(b)),
    rest: all.filter((m) => rank(m) === REST),
  };
}

/** One thread: who does something there, who has worked in it and rests (the last one first; its owner too), and the
 *  others, whose seat alone gives no line. */
export function threadRows(
  team: Member[],
  seats: Member[],
  stuck: Stuck,
  owner?: string,
  retrying?: Stuck,
): Rows & { others: Member[] } {
  const rank = (m: Member) => rankOf(m, stuck, retrying);
  const last = (m: Member) => (m.last_turn_at ? Date.parse(m.last_turn_at) : 0);
  const busy = seats.filter((m) => rank(m) < REST).sort((a, b) => rank(a) - rank(b));
  const rest = seats.filter((m) => rank(m) === REST && (last(m) || m.name === owner)).sort((a, b) => last(b) - last(a));
  const here = new Set([...busy, ...rest].map((m) => m.name));
  return { busy, rest, others: team.filter((m) => !here.has(m.name)) };
}
