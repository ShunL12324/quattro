import { useEffect, useMemo, useState } from "react";

import type { Group } from "../lib/api";
import { runError } from "../lib/format";
import { useStore } from "../lib/store";
import { stateOf, type Still } from "../lib/threads";

/** Why threads stand still, by their owner's last turn: the daemon has one state (`stopped`) for a turn that failed,
 *  one somebody stopped, and a thread nobody went on with. One not read yet is not in it. */
export function useStandstill(threads: Group[]): Record<number, Still> {
  const api = useStore((s) => s.api);
  const [known, setKnown] = useState<Record<string, Still>>({});
  const keys = threads
    .filter((g) => g.work && stateOf(g) === "stopped")
    .map((g) => JSON.stringify([g.id, g.work!.owner, g.work!.since]))
    .join("\n");
  useEffect(() => {
    if (!api || !keys) return;
    let live = true;
    for (const key of keys.split("\n")) {
      const [id, owner] = JSON.parse(key) as [number, string];
      void api.runs(id, owner, undefined, 1).then(
        ([run]) => {
          if (!live) return;
          const why = run?.status === "failed" || run?.status === "stopped" ? run.status : "quiet";
          const error = why === "failed" ? runError(run.error ?? "").split("\n")[0] : "";
          setKnown((all) => ({ ...all, [key]: { why, error } }));
        },
        () => {}, // (it stays with those that wait for the boss)
      );
    }
    return () => {
      live = false;
    };
  }, [api, keys]);
  return useMemo(() => {
    const read = keys.split("\n").filter((key) => known[key]);
    return Object.fromEntries(read.map((key) => [(JSON.parse(key) as [number])[0], known[key]]));
  }, [keys, known]);
}
