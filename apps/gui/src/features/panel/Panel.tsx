// The side panel: the open thread's own page, or the members in Headquarters.
import { useStore } from "../../lib/store";
import { SidePanel } from "./SidePanel";

export function Panel({ groupId }: { groupId: number }) {
  const group = useStore((s) => s.groups.find((x) => x.id === groupId));
  return group && <SidePanel group={group} />;
}
