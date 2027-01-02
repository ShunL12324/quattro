import { type Card, groupRef, type Member } from "../api";
import { cardIndex, leafCards, stageCards } from "../cards";
import { mainOf } from "../threads";
import type { State } from "./state";

/** Shared empty list for selectors (a stable reference keeps memoized values stable). */
export const EMPTY: never[] = [];

/** The members of a project's chat, or while only a thread of it was opened, the same people as there. */
export const teamOf = (s: State, project: number): Member[] =>
  s.members[project] ??
  (s.active !== null && mainOf(s.groups, s.active) === project ? s.members[s.active] : undefined) ??
  EMPTY;

/** What changed in the group's folder: its project's, the same for all its threads. */
export function groupChanges(s: State, chat: number | null) {
  if (chat === null) return undefined;
  const id = mainOf(s.groups, chat);
  const cached = s.changes[id];
  return cached && s.groups.find((g) => g.id === id)?.cwd === cached.cwd ? cached : undefined;
}

/** The tasks of a thread; in Headquarters those of the whole project, its open threads' too. */
export const projectCards = (s: Pick<State, "groups" | "cards">, id: number): Card[] =>
  s.groups
    .filter((g) => g.id === id || (g.project === id && !g.closed_at && !g.draft))
    .flatMap((g) => s.cards[g.id] ?? []);

/** The finished tasks of a chat, the newest first; in Headquarters those of all the project's threads, closed ones too. */
export const finishedCards = (s: Pick<State, "groups" | "cards">, id: number): Card[] =>
  stageCards(
    s.groups.filter((g) => g.id === id || (g.project === id && !g.draft)).flatMap((g) => s.cards[g.id] ?? []),
    "done",
  );

/** Whether a thread has tasks: only then is there a panel beside its chat. */
export function hasTasks(s: Pick<State, "groups" | "cards">, id: number | null): boolean {
  const g = s.groups.find((x) => x.id === id);
  if (!g || g.project === undefined || g.draft) return false;
  const cards = s.cards[g.id];
  return cards ? leafCards(cards).length > 0 : (g.work?.steps.total ?? 0) > 0;
}

/** A card by its number, in whichever thread of the group's project it is (defaults to the open project). */
export function findCard(
  s: Pick<State, "groups" | "cards" | "active">,
  id: number | null,
  inGroup: number | null = s.active,
): Card | undefined {
  if (id === null || inGroup === null) return undefined;
  const direct = s.cards[inGroup];
  if (direct) {
    const hit = cardIndex(direct).get(id);
    if (hit) return hit;
  }
  const project = mainOf(s.groups, inGroup);
  const host = groupRef(project).host;
  for (const g of s.groups) {
    if (g.id === inGroup) continue;
    if (groupRef(g.id).host !== host) continue;
    if (g.id !== project && g.project !== project) continue;
    const cards = s.cards[g.id];
    const hit = cards ? cardIndex(cards).get(id) : undefined;
    if (hit) return hit;
  }
  return undefined;
}

// ------------------------------------------------------------------ derived

/** A member without what it does at the moment. */
export type Teammate = Omit<Member, "action" | "activity">;

/** Members at work right now, the lead first (the typing row shows them and their current step). */
export function workingMembers<M extends Teammate>(members: M[]): M[] {
  return members.filter((m) => m.status === "working").sort((a, b) => Number(b.is_lead) - Number(a.is_lead));
}
