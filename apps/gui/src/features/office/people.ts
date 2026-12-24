// The figures of design/people: who has which, and who is in a thread's room.
import { useMemo } from "react";

import { type Member } from "../../lib/api";
import { useStore } from "../../lib/store";
import { projectOf } from "../../lib/threads";

const files = import.meta.glob<string>("@design/people/*.webp", { eager: true, query: "?url", import: "default" });
const pictures = Object.fromEntries(
  Object.entries(files).map(([file, url]) => [file.replace(/^.*\/|\.webp$/g, ""), url]),
);

/** What a figure does. `free`: nothing to do here right now. */
export type Doing = "work" | "ask" | "stuck" | "wait" | "free";
const CLIP: Record<Doing, string> = { work: "working", ask: "waiting", stuck: "error", wait: "idle", free: "idle" };

export const pictureOf = (figure: string, doing: Doing) => pictures[`${figure}-${CLIP[doing]}`];
export const headOf = (figure: string) => pictures[`${figure}-head`];
export const EMPTY_DESK = pictures["desk-empty"];

const FIGURES = Object.keys(pictures)
  .filter((p) => p.endsWith("-head"))
  .map((p) => p.slice(0, -"-head".length))
  .sort();
const LEAD = "lead";

type Seat = Pick<Member, "id" | "name" | "is_lead">;

/** A figure for each, the same for as long as the team lives: in the order they joined, nobody twice before every
 *  figure is taken. `team` is the project's, so that a member looks the same in all of its threads. */
export function figuresFor(team: number, members: Seat[]): Record<string, string> {
  const out: Record<string, string> = {};
  const others = FIGURES.filter((f) => f !== LEAD);
  let free = [...others];
  for (const m of [...members].sort((a, b) => a.id - b.id)) {
    if (m.is_lead) {
      out[m.name] = LEAD;
      continue;
    }
    if (!free.length) free = [...others];
    let hash = 0;
    for (const c of `${team}:${m.name}`) hash = (Math.imul(hash, 31) + c.codePointAt(0)!) >>> 0;
    out[m.name] = free.splice(hash % free.length, 1)[0];
  }
  return out;
}

/** The team's figures: the same object for as long as the team is the same people. */
export function useFigures(members: Member[]): Record<string, string> {
  const team = useStore((s) => {
    const g = s.groups.find((x) => x.id === members[0]?.group_id);
    return g ? projectOf(g) : (members[0]?.group_id ?? 0);
  });
  const key = JSON.stringify(members.map((m) => [m.id, m.name, m.is_lead]));
  return useMemo(
    () =>
      figuresFor(
        team,
        (JSON.parse(key) as [number, string, boolean][]).map(([id, name, is_lead]) => ({ id, name, is_lead })),
      ),
    [team, key],
  );
}

/** How long somebody stays in the room after a turn there. */
export const LINGER = 30 * 60_000;

/** What a member does in this thread; null when it is not in the room: nothing to do here and no turn for a while. */
export function doing(m: Member, asks: boolean, now: number): Doing | null {
  if (asks || m.waiting?.kind === "boss") return "ask";
  if (m.status === "working") return "work";
  if (m.status === "error") return "stuck";
  if (m.waiting) return "wait";
  // (a daemon that does not say when: everybody is shown, nobody is wrongly away)
  if (m.last_turn_at === undefined) return "free";
  return m.last_turn_at !== null && now - Date.parse(m.last_turn_at) < LINGER ? "free" : null;
}
