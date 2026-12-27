// What scrolls on its own in the side panel (Panel.tsx): the tasks, and the project's tabs (changes, commits, files,
// knowledge, settings).
import { memo } from "react";

import { type PanelTab } from "../../lib/store";
import { ChangesList } from "../changes/ChangesList";
import { FilesTab } from "../files/FilesTab";
import { GraphTab } from "../graph/GraphTab";
import { LibraryTab } from "../library/LibraryTab";
import { GroupSettings } from "./GroupSettings";
import { Pane } from "./Pane";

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
      {tab === "changes" && <ChangesList key={seq} groupId={groupId} />}
      {tab === "graph" && <GraphTab groupId={groupId} />}
      {tab === "files" && <FilesTab groupId={groupId} />}
      {tab === "library" && <LibraryTab groupId={groupId} />}
      {tab === "settings" && (
        <div className="ptab-body">
          <GroupSettings groupId={groupId} />
        </div>
      )}
    </Pane>
  );
});
