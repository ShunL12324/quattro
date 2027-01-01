import { visiblePanelTabs } from "../../lib/model/navigation";
import { groupChanges, useStore } from "../../lib/store";

/** The project's tabs there are, and the one that is chosen among them. */
export function useProjectTabs(project: number) {
  const hasChanges = useStore((s) => !!groupChanges(s, project)?.roots.length);
  // (a first read that failed: the tab says why)
  const firstChangesReadFailed = useStore((s) => {
    const changes = groupChanges(s, project);
    return !!changes?.partial && !!changes.error;
  });
  const selected = useStore((s) => s.panelTab);
  const shown = visiblePanelTabs({ hasChanges, firstChangesReadFailed });
  return { shown, tab: shown.includes(selected) ? selected : shown[0] };
}
