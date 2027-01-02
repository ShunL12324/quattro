// The windows of the project's places, and of what changed: one at a time, over the chat.
import { useTranslation } from "react-i18next";

import { ChangesList } from "../features/changes/ChangesList";
import { LibraryTab } from "../features/library/LibraryTab";
import { MembersTab } from "../features/members/MembersTab";
import { GroupSettings } from "../features/project/GroupSettings";
import { type Place } from "../lib/model/navigation";
import { actions, ChatGroup, useStore } from "../lib/store";
import { mainOf } from "../lib/threads";
import { Pane } from "../ui/Pane";
import { PlaceWindow } from "../ui/PlaceWindow";

export function PlaceWindows({ place, active }: { place: Place; active: number }) {
  const { t } = useTranslation("panel");
  const project = useStore((s) => mainOf(s.groups, active));
  const changesSeq = useStore((s) => s.changesSeq);
  const title = t(`tabs.${place}`);
  return (
    <ChatGroup value={project}>
      <PlaceWindow key={place} place={place} title={title} onClose={actions.closePlace}>
        {place === "changes" ? (
          <ChangesList key={`${active}:${changesSeq}`} groupId={project} />
        ) : place === "members" ? (
          <MembersTab key={active} project={project} active={active} />
        ) : place === "library" ? (
          <LibraryTab key={project} groupId={project} />
        ) : (
          <Pane label={title}>
            <GroupSettings groupId={project} />
          </Pane>
        )}
      </PlaceWindow>
    </ChatGroup>
  );
}
