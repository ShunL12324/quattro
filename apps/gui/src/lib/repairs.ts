// The failures only the boss can repair: no later try gets past them. Decisions lists them beside the questions.
import { useEffect, useMemo } from "react";

import i18n from "../i18n";
import { engineFacts, type Group, groupRef, type Member } from "./api";
import { type RepairKind, repairKind } from "./engineError";
import { isConnectionLost, isRetrying, lastFailure } from "./failed";
import { runError } from "./format";
import { actions, type State, useStore } from "./store";

/** A member whose turn broke off, in its thread. */
interface Stopped {
  g: Group;
  m: Member;
}

/** One thing to repair, with everybody it stopped: one expired sign-in may hold up several tasks. */
export interface Repair {
  /** By computer, engine and kind. */
  key: string;
  kind: RepairKind;
  engine: string;
  stopped: Stopped[];
}

/** What is to be repaired after an error of `engine`, in the app's language; null for every other error. */
export function repairTitle(engine: string, error: string): string | null {
  const kind = repairKind(error);
  return kind ? i18n.t(`app:inbox.repair.${kind}.title`, { engine: engineFacts(engine).name }) : null;
}

/** Why a turn of `engine` broke off, where there is room for one line: what is to be repaired, else the engine's own
 *  words. The chat's failure, opened, has the full text. */
export const failureTitle = (engine: string, error: string) => repairTitle(engine, error) ?? runError(error);

/** In the order of the projects and threads. A failure Quattro tries again by itself is not among them, nor one
 *  that is being tried again right now. */
export function repairsOf(s: Pick<State, "groups" | "members" | "messages" | "retrying">): Repair[] {
  const found = new Map<string, Repair>();
  for (const g of s.groups) {
    if (g.closed_at || !g.failed?.length) continue;
    for (const m of s.members[g.id] ?? []) {
      if (m.status !== "error" || m.retry || isRetrying(s, g.id, m.name)) continue;
      const kind = repairKind(m.activity);
      if (!kind || isConnectionLost(lastFailure(s.messages[g.id] ?? [], m.name) ?? {})) continue;
      const key = `${groupRef(g.id).host ?? ""}:${m.engine}:${kind}`;
      const repair = found.get(key);
      if (repair) repair.stopped.push({ g, m });
      else found.set(key, { key, kind, engine: m.engine, stopped: [{ g, m }] });
    }
  }
  return [...found.values()];
}

export function useRepairs(): Repair[] {
  const groups = useStore((s) => s.groups);
  const members = useStore((s) => s.members);
  const messages = useStore((s) => s.messages);
  const retrying = useStore((s) => s.retrying);
  return useMemo(() => repairsOf({ groups, members, messages, retrying }), [groups, members, messages, retrying]);
}

/** Reads why somebody failed in the threads nobody has opened: their lists name who did, without the reason. */
export function useFailureReasons() {
  const connected = useStore((s) => s.connected);
  const unread = useStore((s) =>
    s.groups
      .filter(
        (g) =>
          !g.closed_at && g.failed?.some((name) => s.members[g.id]?.find((m) => m.name === name)?.status !== "error"),
      )
      .map((g) => g.id)
      .join(),
  );
  useEffect(() => {
    if (unread && connected !== false) void actions.loadMembers(unread.split(",").map(Number));
  }, [unread, connected]);
}
