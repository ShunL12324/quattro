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
    const out: { g: Group; groupName: string; thread: string; hostName: string | null; m: Message; open: boolean }[] =
      [];
    const seen = new Set<string>();
    // the project, and the thread where it has others beside it
    const namesOf = (g: Group) => ({
      g,
      groupName: groups.find((x) => x.id === projectOf(g))?.name ?? g.name,
      thread: several(groups, g.id) ? threadTitle(g) : "",
    });
    for (const g of groups) {
      const list = storeAsks[g.id] ?? fetched[g.id] ?? [];
      const hostId = groupRef(g.id).host;
      const hostName = hostId !== null ? (hostNames.get(hostId) ?? null) : null;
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
      const hostId = groupRef(g.id).host;
      const hostName = hostId !== null ? (hostNames.get(hostId) ?? null) : null;
      out.push({ ...namesOf(g), hostName, m, open: false });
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
          items.map(({ g, groupName, thread, hostName, m, open }) => {
            const groupId = g.id;
            const key = `${groupId}:${m.id}`;
            const rec = answered[key];
            const names = new Set((membersByGroup[groupId] ?? []).map((x) => x.name));
            return (
              <div className="inbox-item" key={key}>
                <div className="inbox-group-head">
                  <button
                    type="button"
                    className="inbox-group-link"
                    {...tip(t("inbox.openInGroup", { group: thread ? `${groupName} · ${thread}` : groupName }))}
                    onClick={() => jumpTo(groupId, m.id)}
                  >
                    <GroupMark id={projectOf(g)} />
                    <span className="clip">{groupName}</span>
                    {thread && <span className="clip inbox-thread">{thread}</span>}
                    {hostName && <span className="inbox-host">· {hostName}</span>}
                  </button>
                  <small className="inbox-meta" {...tip(fullTime(m.created_at))}>
                    {shownName(m.sender)} · {hhmm(m.created_at)}
                  </small>
                </div>
                <ChatGroup value={groupId}>
                  <Decision
                    m={m}
                    groupId={groupId}
                    waiting={open}
                    choice={rec?.choice}
                    reply={rec?.reply}
                    names={names}
                    heading="h2"
                    onAnswered={(choice, reply) => {
                      // Snapshot the message in `fetched` so the answered card can stay collapsed in place
                      setFetched((prev) =>
                        prev[groupId]?.some((x) => x.id === m.id)
                          ? prev
                          : { ...prev, [groupId]: [...(prev[groupId] ?? []), m] },
                      );
                      setAnswered((prev) => ({ ...prev, [key]: { choice, reply } }));
                    }}
                  />
                </ChatGroup>
              </div>
            );
          })
        )}
      </div>
    </Dialog>
  );
}
