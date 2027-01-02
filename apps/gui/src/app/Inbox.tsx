// Decisions: all that waits for the boss in every project. The open questions (read here for threads not opened yet)
// are answered in it, and what only the boss can repair is tried again from it; each leads to its message in the chat.
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../design";
import { Decision } from "../features/chat/Decision";
import { type Group, groupRef, type Message } from "../lib/api";
import { goToFailure } from "../lib/failed";
import { goTo } from "../lib/focus";
import { type Repair, useRepairs } from "../lib/repairs";
import { actions, ChatGroup, useStore } from "../lib/store";
import { projectOf } from "../lib/threads";
import { Dialog } from "../ui/Dialog";
import { PaneState } from "../ui/PaneState";
import { InboxRepair } from "./InboxRepair";
import { InboxSource } from "./InboxSource";

interface AnsweredRecord {
  choice?: string;
  reply?: string;
}

interface InboxEntry {
  g: Group;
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
  const { g, m, open } = entry;
  const groupId = g.id;
  const roster = membersFor(g, groups, membersByGroup);
  const names = new Set(roster.map((x) => x.name));
  const sender = roster.find((x) => x.name === m.sender);
  return (
    <div className="inbox-item">
      <InboxSource g={g} name={m.sender} who={sender} at={m.created_at} onOpen={() => onJump(groupId, m.id)} />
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
  const storeAsks = useStore((s) => s.asks);
  const membersByGroup = useStore((s) => s.members);
  const repairs = useRepairs();
  const [tried, setTried] = useState<Repair[]>([]);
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

  // Build flat list of open decisions (plus any just answered during this inbox visit so their
  // collapse animation finishes smoothly in place).
  const items = useMemo(() => {
    const out: InboxEntry[] = [];
    const seen = new Set<string>();
    for (const g of groups) {
      const list = storeAsks[g.id] ?? fetched[g.id] ?? [];
      for (const m of list) {
        const key = `${g.id}:${m.id}`;
        seen.add(key);
        out.push({ g, m, open: !(key in answered) });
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
      out.push({ g, m, open: false });
    }
    return out;
  }, [groups, storeAsks, fetched, answered]);

  // (one tried again from here keeps its place until Decisions is closed)
  const shown = [...repairs, ...tried.filter((r) => !repairs.some((x) => x.key === r.key))];
  // in the order of the projects and threads, what was asked in a thread before what broke off there
  const place = (g: Group) => groups.findIndex((x) => x.id === g.id);
  const rows = [
    ...items.map((entry) => ({ entry, repair: null, at: place(entry.g) })),
    ...shown.map((repair) => ({ entry: null, repair, at: place(repair.stopped[0].g) })),
  ].sort((a, b) => a.at - b.at);

  const loading = !!api && missing.length > 0;
  const jumpTo = (groupId: number, messageId: number) => {
    onClose();
    actions.closeMember();
    void goTo(groupId, messageId);
  };

  return (
    <Dialog name="inbox" title={t("rail.inbox")} focusField={false} onClose={onClose}>
      <div className="inbox-dialog">
        {loading && rows.length === 0 ? (
          <PaneState text={t("inbox.loading")} loading />
        ) : rows.length === 0 ? (
          <div className="inbox-empty">
            <span className="inbox-done-mark" aria-hidden="true">
              <Icon name="done" size="large" />
            </span>
            <h3>{t("inbox.emptyTitle")}</h3>
            <p>{t("inbox.emptyBody")}</p>
          </div>
        ) : (
          rows.map(({ entry, repair }) => {
            if (repair)
              return (
                <InboxRepair
                  key={repair.key}
                  repair={repair}
                  stands={repairs.includes(repair)}
                  onOpen={(thread, member) => {
                    onClose();
                    actions.closeMember();
                    void goToFailure(thread, member);
                  }}
                  onRetry={() => setTried((prev) => [...prev.filter((r) => r.key !== repair.key), repair])}
                />
              );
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
