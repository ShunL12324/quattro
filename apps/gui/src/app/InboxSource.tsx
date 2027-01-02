// Where an item of Decisions comes from: its thread, which the line opens at the message, and who it is about.
import { useTranslation } from "react-i18next";

import { GroupMark, Icon } from "../design";
import { type Group, groupRef } from "../lib/api";
import { fullTime, hhmm, shownName } from "../lib/format";
import { useStore } from "../lib/store";
import { projectOf, several, threadTitle } from "../lib/threads";
import { tip } from "../ui/tooltip";

interface Person {
  name: string;
  title?: string;
  is_lead: boolean;
}

export function InboxSource({
  g,
  name,
  who,
  at,
  onOpen,
}: {
  g: Group;
  name: string;
  /** Who `name` is, as far as the members are read. */
  who?: Person;
  at?: string | null;
  onOpen: () => void;
}) {
  const { t } = useTranslation(["app", "common"]);
  // the project, and the thread where it has others beside it
  const groupName = useStore((s) => (s.groups.find((x) => x.id === projectOf(g))?.name ?? g.name).trim());
  const thread = useStore((s) => (several(s.groups, g.id) ? threadTitle(g).trim() : ""));
  const host = groupRef(g.id).host;
  const hostName = useStore((s) => (host === null ? "" : s.hosts.find((h) => h.id === host)?.name.trim() || ""));
  const displayName = shownName(name);
  const title = who?.title || (who?.is_lead ? t("common:role.lead") : "");
  const label = title && title.toLowerCase() !== displayName.toLowerCase() ? `${displayName} · ${title}` : displayName;
  const place = [groupName, thread].filter(Boolean).join(" / ");
  const openLabel = t("inbox.openInGroup", { group: [place, hostName].filter(Boolean).join(" · ") });

  return (
    <div className="inbox-group-head inbox-source">
      <button type="button" className="inbox-group-link" aria-label={openLabel} {...tip(openLabel)} onClick={onOpen}>
        <GroupMark id={projectOf(g)} />
        {groupName && <span className="clip">{groupName}</span>}
        {groupName && thread && (
          <span className="inbox-separator" aria-hidden="true">
            /
          </span>
        )}
        {thread && <span className="clip inbox-thread">{thread}</span>}
        {hostName && <span className="inbox-host">{place ? `· ${hostName}` : hostName}</span>}
        <Icon name="arrow-right" size="inline" />
      </button>
      <small className="inbox-meta" {...(at ? tip(fullTime(at)) : {})}>
        {label}
        {at && (
          <>
            {" · "}
            <time>{hhmm(at)}</time>
          </>
        )}
      </small>
    </div>
  );
}
