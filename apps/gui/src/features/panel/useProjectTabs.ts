import { PANEL_PAGES, type PanelPage } from "../../lib/model/navigation";
import { groupChanges, useStore } from "../../lib/store";

/** The tabs there are, and the one that is chosen among them. (Nothing changed: there is no tab for it.) */
export function useProjectTabs(project: number): { pages: PanelPage[]; page: PanelPage } {
  const changed = useStore((s) => {
    const changes = groupChanges(s, project);
    // (a first read that failed: the tab says why)
    return !!changes?.roots.length || (!!changes?.partial && !!changes.error);
  });
  const chosen = useStore((s) => s.panelPage);
  const pages = PANEL_PAGES.filter((p) => changed || p !== "changes");
  return { pages, page: pages.includes(chosen) ? chosen : "tasks" };
}
