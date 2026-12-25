import { useEffect, useState } from "react";

import { type Api, type Card, type Proof } from "../../lib/api";
import { useStore } from "../../lib/store";

/** The last answer for each thread, shown at once when it is opened again. */
const kept = new WeakMap<Api, Map<number, Proof[] | null>>();

/** What the daemon saw of a thread's steps when they were handed in, by card; read again when a step is done or
 *  comes back. null while it is not known, and from an older daemon, which has none. */
export function useFacts(groupId: number, cards: Card[]) {
  const api = useStore((s) => s.api)!;
  let answers = kept.get(api);
  if (!answers) kept.set(api, (answers = new Map<number, Proof[] | null>()));
  const known = answers;
  const [, drawn] = useState(0);
  const state = cards.map((c) => `${c.id}${c.status === "done" ? c.updated_at : c.open?.kind === "finished"}`).join();
  useEffect(() => {
    let live = true;
    const done = (list: Proof[] | null) => {
      known.set(groupId, list);
      if (live) drawn((n) => n + 1);
    };
    api.facts(groupId).then(
      (list) => done(Array.isArray(list) ? list : null),
      () => done(known.get(groupId) ?? null),
    );
    return () => {
      live = false;
    };
  }, [api, groupId, state, known]);
  return known.get(groupId) ?? null;
}
