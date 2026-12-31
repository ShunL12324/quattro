// Cross-group 待我决定 inbox dialog (Silver design-next/pages.js inboxDialog(), design/css/decision.css):
// collects open decisions from every group (fetching asks for groups not opened yet) and lets the
// boss answer any of them directly or jump into that group's conversation.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { GroupMark, Icon } from "../design";
import { Decision } from "../features/chat/Decision";
import { type Group, groupRef, type Message } from "../lib/api";
import { goTo } from "../lib/focus";
import { fullTime, hhmm, shownName } from "../lib/format";
import { actions, ChatGroup, useStore } from "../lib/store";
import { projectOf, several, threadTitle } from "../lib/threads";
import { Dialog } from "../ui/Dialog";
import { PaneState } from "../ui/PaneState";
import { tip } from "../ui/tooltip";

interface AnsweredRecord {
  choice?: string;
  reply?: string;
}

interface InboxEntry {
  g: Group;
  groupName: string;
  thread: string;
  hostName: string | null;
  m: Message;
  open: boolean;
}

function membersFor(
  g: Group,
  groups: Group[],
  membersByGroup: Record<number, { name: string; title?: string; is_lead: boolean }[]>,
) {
  const project = projectOf(g);
  const direct = membersByGroup[g.id] ?? membersByGroup[project];
  if (direct?.length) return direct;
  const host = groupRef(project).host;
  for (const sibling of groups) {
    if (groupRef(sibling.id).host !== host || projectOf(sibling) !== project) continue;
    const list = membersByGroup[sibling.id];
    if (list?.length) return list;
  }
  return [];
}

function InboxRow({
  entry,
  groups,
  membersByGroup,
  record,
  onJump,
  onAnswered,
}: {
  entry: InboxEntry;
  groups: Group[];
  membersByGroup: Record<number, { name: string; title?: string; is_lead: boolean }[]>;
  record?: AnsweredRecord;
  onJump: (groupId: number, messageId: number) => void;
  onAnswered: (choice?: string, reply?: string) => void;
}) {
  const { t } = useTranslation(["app", "common"]);
  const { g, groupName, thread, hostName, m, open } = entry;
  const groupId = g.id;
  const roster = membersFor(g, groups, membersByGroup);
  const names = new Set(roster.map((x) => x.name));
  const sender = roster.find((x) => x.name === m.sender);
  const displayName = shownName(m.sender);
  const senderTitle = sender?.title || (sender?.is_lead ? t("common:role.lead") : "");
  const senderLabel =
    senderTitle && senderTitle.toLowerCase() !== displayName.toLowerCase()
      ? `${displayName} · ${senderTitle}`
      : displayName;
  const parts = [groupName, thread].filter(Boolean);
  const destination = hostName ? (parts.length ? `${parts.join(" / ")} · ${hostName}` : hostName) : parts.join(" / ");
  const openLabel = t("inbox.openInGroup", { group: destination });

  return (
    <div className="inbox-item">
      <div className="inbox-group-head inbox-source">
        <button
          type="button"
          className="inbox-group-link"
          aria-label={openLabel}
          {...tip(openLabel)}
          onClick={() => onJump(groupId, m.id)}
        >
          <GroupMark id={projectOf(g)} />
          {groupName && <span className="clip">{groupName}</span>}
          {groupName && thread && (
            <span className="inbox-separator" aria-hidden="true">
              /
            </span>
          )}
          {thread && <span className="clip inbox-thread">{thread}</span>}
          {hostName && <span className="inbox-host">{parts.length ? `· ${hostName}` : hostName}</span>}
          <Icon name="arrow-right" size={14} />
        </button>
        <small className="inbox-meta" {...tip(fullTime(m.created_at))}>
          {senderLabel} · <time>{hhmm(m.created_at)}</time>
        </small>
      </div>
      <ChatGroup value={groupId}>
        <Decision
          m={m}
          groupId={groupId}
          waiting={open}
          choice={record?.choice}
          reply={record?.reply}
          names={names}
          heading="h2"
          onAnswered={onAnswered}
        />
      </ChatGroup>
    </div>
  );
}

export function Inbox({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation("app");
  const api = useStore((s) => s.api);
  const groups = useStore((s) => s.groups);
  const hosts = useStore((s) => s.hosts);
  const storeAsks = useStore((s) => s.asks);
  const membersByGroup = useStore((s) => s.members);
  const [fetched, setFetched] = useState<Record<number, Message[]>>({});
  const [answered, setAnswered] = useState<Record<string, AnsweredRecord>>({});

  // Groups that report waiting decisions (or already have open asks in the store)
  const waitingGroupIds = useMemo(
    () => groups.filter((g) => (g.waiting ?? 0) > 0 || (storeAsks[g.id]?.length ?? 0) > 0).map((g) => g.id),
    [groups, storeAsks],
  );
  const missing = useMemo(
    () => waitingGroupIds.filter((id) => storeAsks[id] === undefined && fetched[id] === undefined),
    [waitingGroupIds, storeAsks, fetched],
  );
  const missingKey = missing.join(",");

  // Backfill asks for groups that have waiting > 0 but have not been opened yet
  useEffect(() => {
    if (!api || !missing.length) return;
    let alive = true;
    void Promise.all(
      missing.map(async (id) => {
        const list = await api.asks(id).catch(() => [] as Message[]);
        return [id, list] as const;
      }),
    ).then((entries) => {
      if (!alive) return;
      setFetched((prev) => ({ ...prev, ...Object.fromEntries(entries) }));
    });
    return () => {
      alive = false;
    };
  }, [api, missingKey]); // eslint-disable-line react-hooks/exhaustive-deps -- missingKey serializes the missing group ids so fresh array references do not re-fetch

  const hostNames = useMemo(() => new Map(hosts.map((h) => [h.id, h.name])), [hosts]);

  // Build flat list of open decisions (plus any just answered during this inbox visit so their
  // collapse animation finishes smoothly in place).
  const items = useMemo(() => {
    const out: InboxEntry[] = [];
    const seen = new Set<string>();
    // the project, and the thread where it has others beside it
    const namesOf = (g: Group) => ({
      g,
      groupName: (groups.find((x) => x.id === projectOf(g))?.name ?? g.name).trim(),
      thread: several(groups, g.id) ? threadTitle(g).trim() : "",
    });
    const hostOf = (g: Group) => {
      const hostId = groupRef(g.id).host;
      return hostId !== null ? hostNames.get(hostId)?.trim() || null : null;
    };
    for (const g of groups) {
      const list = storeAsks[g.id] ?? fetched[g.id] ?? [];
      const hostName = hostOf(g);
      for (const m of list) {
        const key = `${g.id}:${m.id}`;
        seen.add(key);
        out.push({ ...namesOf(g), hostName, m, open: !(key in answered) });
      }
    }
    // Keep decisions that were answered inside this dialog after SSE removes them from storeAsks
    for (const [key] of Object.entries(answered)) {
      if (seen.has(key)) continue;
      const [gidStr, midStr] = key.split(":");
      const gid = Number(gidStr);
      const mid = Number(midStr);
      const g = groups.find((x) => x.id === gid);
      const m = fetched[gid]?.find((x) => x.id === mid);
      if (!g || !m) continue;
      out.push({ ...namesOf(g), hostName: hostOf(g), m, open: false });
    }
    return out;
  }, [groups, storeAsks, fetched, hostNames, answered]);

  const loading = !!api && missing.length > 0;
  const jumpTo = (groupId: number, messageId: number) => {
    onClose();
    actions.closeMember();
    void goTo(groupId, messageId);
  };

  return (
    <Dialog name="inbox" title={t("rail.inbox")} focusField={false} onClose={onClose}>
      <div className="inbox-dialog">
        {loading && items.length === 0 ? (
          <PaneState text={t("inbox.loading")} loading />
        ) : items.length === 0 ? (
          <div className="inbox-empty">
            <span className="inbox-done-mark" aria-hidden="true">
              <Icon name="done" size={24} />
            </span>
            <h3>{t("inbox.emptyTitle")}</h3>
            <p>{t("inbox.emptyBody")}</p>
          </div>
        ) : (
          items.map((entry) => {
            const { g, m } = entry;
            const key = `${g.id}:${m.id}`;
            return (
              <InboxRow
                key={key}
                entry={entry}
                groups={groups}
                membersByGroup={membersByGroup}
                record={answered[key]}
                onJump={jumpTo}
                onAnswered={(choice, reply) => {
                  // Snapshot the message in `fetched` so the answered card can stay collapsed in place
                  setFetched((prev) =>
                    prev[g.id]?.some((x) => x.id === m.id) ? prev : { ...prev, [g.id]: [...(prev[g.id] ?? []), m] },
                  );
                  setAnswered((prev) => ({ ...prev, [key]: { choice, reply } }));
                }}
              />
            );
          })
        )}
      </div>
    </Dialog>
  );
}
