import { useMemo } from "react";

import { EMPTY, groupChanges, useStore } from "../../lib/store";
import { filesOf, indexProjectCards, partitionChanges } from "./files";

/** How many files a thread's own branches changed, as its list shows them; missing when there are none or they are not
 *  known yet. */
export function useThreadFiles(project: number, active: number): number | undefined {
  const roots = useStore((s) => groupChanges(s, project)?.roots ?? EMPTY);
  const groups = useStore((s) => s.groups);
  const cards = useStore((s) => s.cards);
  return useMemo(() => {
    if (active === project) return undefined;
    const { threadCardIds } = indexProjectCards(groups, cards, project, active, true);
    const { ownRoots } = partitionChanges(roots, true, project, active, threadCardIds);
    return ownRoots.reduce((sum, r) => sum + filesOf(r).length, 0) || undefined;
  }, [roots, groups, cards, project, active]);
}
