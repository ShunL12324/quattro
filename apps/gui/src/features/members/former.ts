// The group's former members (dismissed, still on record), fetched again whenever someone joins,
// leaves or comes back.
import { useEffect, useState } from "react";

import type { FormerMember } from "../../lib/api";
import { useStore } from "../../lib/store";

export function useFormer(groupId: number): FormerMember[] {
  const api = useStore((s) => s.api)!;
  // the seats, not the members: a status or activity change does not refetch
  const seats = useStore((s) => (s.members[groupId] ?? []).map((m) => m.id).join(","));
  const [list, setList] = useState<FormerMember[]>([]);
  useEffect(() => {
    let live = true;
    // a daemon without former members (older version) just shows none
    api.former(groupId).then(
      (l) => live && setList(l),
      () => live && setList([]),
    );
    return () => {
      live = false;
    };
  }, [api, groupId, seats]);
  return list;
}
