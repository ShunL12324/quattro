// What scrolls on its own in the side panel (Panel.tsx): the tasks, and the project's tabs (changes, commits, files,
// knowledge, settings).
import { memo, type ReactNode } from "react";

import { type PanelTab } from "../../lib/model/navigation";
import { ChangesList } from "../changes/ChangesList";
import { FilesTab } from "../files/FilesTab";
import { GraphTab } from "../graph/GraphTab";
import { LibraryTab } from "../library/LibraryTab";
import { GroupSettings } from "./GroupSettings";
import { Pane } from "./Pane";

interface TabPaneContentProps {
  groupId: number;
  seq: number;
}

const TAB_RENDERERS: Record<PanelTab, (props: TabPaneContentProps) => ReactNode> = {
  changes: ({ groupId, seq }) => <ChangesList key={seq} groupId={groupId} />,
  graph: ({ groupId }) => <GraphTab groupId={groupId} />,
  files: ({ groupId }) => <FilesTab groupId={groupId} />,
  library: ({ groupId }) => <LibraryTab groupId={groupId} />,
  settings: ({ groupId }) => (
    <div className="ptab-body">
      <GroupSettings groupId={groupId} />
    </div>
  ),
};

/** One of the project's tabs. Memoized, so a switch renders no tab again (`seq`: the changes' reopen count, which
 *  starts the list afresh). */
export const TabPane = memo(function TabPane({
  tab,
  label,
  groupId,
  seq,
}: {
  tab: PanelTab;
  label: string;
  groupId: number;
  seq: number;
}) {
  return (
    <Pane label={label} role="tabpanel" seq={seq}>
      {TAB_RENDERERS[tab]({ groupId, seq })}
    </Pane>
  );
});
