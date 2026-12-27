import { Activity, type ComponentType, useState } from "react";

import { groupRef } from "../lib/api";
import { CACHED_VIEWS, ChatGroup, useStore } from "../lib/store";

/** Retain recently visited views on this computer across switches. Activity disconnects hidden views' effects. */
export function GroupViews({ groupId, view: View }: { groupId: number; view: ComponentType<{ groupId: number }> }) {
  const [recent, setRecent] = useState([groupId]);
  if (recent[0] !== groupId) {
    setRecent([groupId, ...recent.filter((id) => id !== groupId)].slice(0, CACHED_VIEWS));
  }
  const groups = useStore((s) => s.groups);
  const prepared = useStore((s) => s.preparedChats);
  // the one being pointed at has its own place: it is there however many were visited
  const views = [...new Set([groupId, ...prepared.slice(0, 1), ...recent, ...prepared])];
  return views
    .filter((id) => groupRef(id).host === groupRef(groupId).host && groups.some((g) => g.id === id))
    .slice(0, CACHED_VIEWS + 1)
    .sort((a, b) => a - b)
    .map((id) => (
      <Activity key={id} mode={id === groupId ? "visible" : "hidden"}>
        <ChatGroup value={id}>
          <View groupId={id} />
        </ChatGroup>
      </Activity>
    ));
}
