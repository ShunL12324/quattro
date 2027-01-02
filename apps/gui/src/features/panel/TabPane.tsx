// The pages of the side panel (Panel.tsx) that are a list which scrolls on its own: what changed, the files, the
// knowledge, the settings.
import { memo, type ReactNode } from "react";

import { type PanelPage } from "../../lib/model/navigation";
import { Pane } from "../../ui/Pane";
import { ChangesList } from "../changes/ChangesList";
import { FilesTab } from "../files/FilesTab";
import { LibraryTab } from "../library/LibraryTab";
import { GroupSettings } from "../project/GroupSettings";

export type ListPage = Exclude<PanelPage, "tasks" | "members">;

const PAGES: Record<ListPage, (groupId: number, seq: string) => ReactNode> = {
  changes: (groupId, seq) => <ChangesList key={seq} groupId={groupId} />,
  files: (groupId) => <FilesTab groupId={groupId} />,
  library: (groupId) => <LibraryTab groupId={groupId} />,
  settings: (groupId) => (
    <div className="ptab-body">
      <GroupSettings groupId={groupId} />
    </div>
  ),
};

/** One of them. Memoized, so a switch renders no page again (`seq`: another one starts the changes afresh, at the
 *  top). */
export const TabPane = memo(function TabPane({
  page,
  label,
  groupId,
  seq = "",
}: {
  page: ListPage;
  label: string;
  groupId: number;
  seq?: string;
}) {
  return (
    <Pane label={label} role="tabpanel" seq={seq}>
      {PAGES[page](groupId, seq)}
    </Pane>
  );
});
