import {
  type DaemonEvent,
  errorText,
  groupRef,
  inTauri,
  type Member,
  type Message,
  remoteEvent,
  type RemoteHost,
} from "../api";
import { atWindow, requestAttention, whenBack } from "../attention";
import { pruneDecisionDrafts } from "../decisionDrafts";
import { alertsBoss, countsAsUnread, updatesLastLine } from "../model/messages";
import { initialPrefs, shouldNotifyMessage } from "../prefs";
import { renamed } from "../rename";
import { chatName, mainOf } from "../threads";
import { inProject, refreshChanges } from "./changes";
import { lastSent } from "./composer";
import { loadGroup, lookedAt, markSeen, reading, select } from "./conversations";
import { olderInFlight, rememberTails, unjoined } from "./history";
import { arrived, lineOf, listed, liveKey, sortMembers, upsert, waitsOn, whole, withName, withRun } from "./merge";
import { reload, UNREAD_CAP } from "./projects";
import { refreshSchedules } from "./schedules";
import { fail, SEEN_KEY, set, state } from "./state";
import { refreshAsks } from "./tasks";

type EventObserver = (e: DaemonEvent, members: Record<number, Member[] | undefined>) => void;
const eventObservers = new Set<EventObserver>();

/** Subscribes a feature observer (such as the 3D room animator) to incoming daemon events. */
export function observeEvents(observer: EventObserver): () => void {
  eventObservers.add(observer);
  return () => eventObservers.delete(observer);
}

export function applyEvent(e: DaemonEvent) {
  for (const observe of eventObservers) observe(e, state.members);
  switch (e.kind) {
    case "group": {
      const hadNone = state.active === null;
      const prev = state.groups.find((g) => g.id === e.group.id);
      set((s) => ({ groups: upsert(s.groups, whole(e.group)) }));
      if (hadNone) void select(e.group.id);
      if (inProject(e.group.id) && prev?.cwd !== e.group.cwd) void refreshChanges(e.group.id);
      if (
        prev &&
        (prev.closed_at !== e.group.closed_at || prev.name !== e.group.name || prev.title !== e.group.title) &&
        state.schedules.some((w) => w.group_id === e.group.id || w.project_id === e.group.id)
      ) {
        void refreshSchedules();
      }
      break;
    }
    case "work":
      set((s) => ({ groups: listed(s.groups, e.group_id, () => ({ work: e.work })) }));
      break;
    case "shares":
      set((s) => ({ groups: listed(s.groups, e.group_id, () => ({ shares: e.shares })) }));
      break;
    case "group_removed": {
      unjoined.delete(e.group_id);
      olderInFlight.delete(e.group_id);
      lastSent.delete(e.group_id);
      pruneDecisionDrafts(e.group_id, []);
      const wasActive = state.active === e.group_id;
      const gone = state.groups.find((g) => g.id === e.group_id);
      const next = wasActive
        ? ((
            state.groups.find((g) => g.id === gone?.project) ??
            state.groups.find((g) => g.id !== e.group_id && g.project !== e.group_id)
          )?.id ?? null)
        : state.active;
      set((s) => {
        const { [e.group_id]: _m, ...messages } = s.messages;
        const { [e.group_id]: _mem, ...members } = s.members;
        const { [e.group_id]: _c, ...cards } = s.cards;
        const { [e.group_id]: _r, ...replyTo } = s.replyTo;
        const { [e.group_id]: left, ...drafts } = s.drafts;
        for (const f of left?.files ?? []) {
          f.cancel?.();
          if (f.preview) URL.revokeObjectURL(f.preview);
        }
        const { [e.group_id]: _chg, ...changes } = s.changes;
        const { [e.group_id]: _l, ...loaded } = s.loaded;
        const { [e.group_id]: _s, ...seen } = s.seen;
        const { [e.group_id]: _attention, ...attention } = s.attention;
        const { [e.group_id]: _unread, ...unread } = s.unread;
        const { [e.group_id]: _asks, ...asks } = s.asks;
        const { [e.group_id]: _sending, ...sending } = s.sending;
        const { [e.group_id]: _library, ...librarySeq } = s.librarySeq;
        localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
        return {
          attention,
          unread,
          asks,
          sending,
          librarySeq,
          preparedChats: s.preparedChats.filter((id) => id !== e.group_id),
          liveRuns: Object.fromEntries(Object.entries(s.liveRuns).filter(([, run]) => run.group_id !== e.group_id)),
          groups: s.groups.filter((g) => g.id !== e.group_id),
          active: next,
          member: wasActive || s.member?.group === e.group_id ? null : s.member,
          changes,
          messages,
          members,
          cards,
          replyTo,
          drafts,
          loaded,
          seen,
          schedules: s.schedules.filter((w) => w.group_id !== e.group_id && w.project_id !== e.group_id),
        };
      });
      if (wasActive && next !== null)
        void loadGroup(next).catch((err) => {
          if (state.active === next) fail(errorText(err));
        });
      break;
    }
    case "message": {
      const m = e.message;
      // an @boss (asks carry one too) draws the boss's eye; only asks wait for a decision
      const toBoss = alertsBoss(m) && m.mentions.includes("boss");
      set((s) => {
        // one sent from here, whose answer is still on its way
        const mine = m.sender === "boss" ? s.sending[e.group_id]?.find((x) => x.text === m.text) : undefined;
        const fresh = m.id > (s.groups.find((g) => g.id === e.group_id)?.last_message_id ?? 0);
        return {
          ...arrived(s, e.group_id, m, mine),
          unread:
            fresh && countsAsUnread(m)
              ? { ...s.unread, [e.group_id]: Math.min((s.unread[e.group_id] ?? 0) + 1, UNREAD_CAP) }
              : s.unread,
          // Rail: newest id for unread, newest @boss for the "@" badge, open asks for the count.
          groups: listed(s.groups, e.group_id, (g) => (fresh && updatesLastLine(m) ? lineOf(m, g) : {})).map((g) =>
            g.id !== e.group_id || m.id <= (g.last_message_id ?? 0)
              ? g
              : {
                  ...g,
                  last_message_id: m.id,
                  last_mention_id: toBoss ? m.id : g.last_mention_id,
                },
          ),
        };
      });
      // a new decision, or the boss speaking (which may answer some), changes what is open
      // (a question is withdrawn when its thread is closed: a plain message from then on)
      if (m.kind === "ask" || m.sender === "boss" || m.meta?.withdrawn) void refreshAsks(e.group_id).catch(() => {});
      if (reading(e.group_id) && !document.hidden) markSeen(e.group_id);
      const { notify: notifyMode, notifySound } = initialPrefs();
      if (shouldNotifyMessage(m, notifyMode)) {
        if (document.hidden || !reading(e.group_id)) void notify(e.group_id, m, notifySound);
        const unfocused = !atWindow();
        if (unfocused || !reading(e.group_id)) {
          set((s) => ({ attention: { ...s.attention, [e.group_id]: (s.attention[e.group_id] ?? 0) + 1 } }));
        }
        if (unfocused) void requestAttention();
      }
      break;
    }
    // nothing new to read: only a conversation already loaded takes it
    case "aside":
      set((s) => ({
        messages: s.messages[e.group_id]
          ? { ...s.messages, [e.group_id]: upsert(s.messages[e.group_id], e.message) }
          : s.messages,
        groups: listed(s.groups, e.group_id, (g) => lineOf(e.message, g)),
      }));
      break;
    case "member":
      set((s) => ({
        members: { ...s.members, [e.group_id]: sortMembers(upsert(s.members[e.group_id], e.member)) },
        groups: listed(s.groups, e.group_id, (g) => ({
          at_work: withName(g.at_work, e.member.name, e.member.status === "working"),
          waited_for: withName(g.waited_for, e.member.name, waitsOn(e.member)),
          failed: withName(g.failed, e.member.name, e.member.status === "error"),
          stopped: withName(g.stopped, e.member.name, e.member.status === "stopped"),
        })),
      }));
      break;
    case "member_renamed":
      set((s) => ({
        ...renamed(s, e.group_id, e.from, e.to),
        schedules: s.schedules.map((w) =>
          w.group_id === e.group_id && w.member === e.from ? { ...w, member: e.to } : w,
        ),
      }));
      break;
    case "member_removed": {
      const { [liveKey(e.group_id, e.name)]: _run, ...liveRuns } = state.liveRuns;
      set((s) => ({
        liveRuns,
        schedules: s.schedules.filter((w) => !(w.group_id === e.group_id && w.member === e.name)),
        members: { ...s.members, [e.group_id]: (s.members[e.group_id] ?? []).filter((m) => m.name !== e.name) },
        groups: listed(s.groups, e.group_id, (g) => ({
          at_work: withName(g.at_work, e.name, false),
          waited_for: withName(g.waited_for, e.name, false),
          failed: withName(g.failed, e.name, false),
          stopped: withName(g.stopped, e.name, false),
        })),
      }));
      break;
    }
    case "card":
      set((s) => ({
        cards: { ...s.cards, [e.group_id]: upsert(s.cards[e.group_id], { ...e.card, body_left_out: false }) },
      }));
      break;
    case "run":
      if (e.run.ended_at && inProject(mainOf(state.groups, e.group_id))) void refreshChanges(e.group_id);
      set((s) => {
        const goesOn = e.run.status === "running" && s.liveRuns[liveKey(e.group_id, e.run.member)]?.id === e.run.id;
        return { runSeq: goesOn ? s.runSeq : s.runSeq + 1, liveRuns: withRun(s.liveRuns, e.run) };
      });
      break;
    case "draining":
      set({ draining: true, waitsFor: e.waits_for ?? [] });
      break;
    case "pause":
      set({ pause: e.pause });
      break;
    case "im":
      set({ im: e.channels });
      break;
    case "quota":
      set((s) => ({ quota: { ...s.quota, [e.snapshot.engine]: e.snapshot } }));
      break;
    case "usage_settings":
      set({ usageSettings: e.settings });
      break;
    case "remote_host":
      set({ remoteHost: e.host });
      break;
    case "library":
      set((s) => ({ librarySeq: { ...s.librarySeq, [e.group_id]: (s.librarySeq[e.group_id] ?? 0) + 1 } }));
      break;
    case "wakeups_changed":
      void refreshSchedules();
      break;
    case "remote_hosts":
      hostsChanged(e.hosts);
      break;
    case "handed_back":
      // Animated in the 3D space via event observers; no store state changes.
      break;
    case "remote_event": {
      const inner = e.event;
      // a paired computer's own handing over, pause, IM and remote control are none of this app's business
      if (
        inner.kind !== "draining" &&
        inner.kind !== "pause" &&
        inner.kind !== "im" &&
        !inner.kind.startsWith("remote")
      )
        applyEvent(remoteEvent(inner, e.host));
      break;
    }
  }
}

/** The paired computers changed: one that came online is read again (it may have changed while
 *  away); the groups of one that was forgotten go. */
function hostsChanged(hosts: RemoteHost[]) {
  const before = state.hosts;
  set({ hosts });
  const back = hosts.filter((h) => h.state === "online" && before.find((b) => b.id === h.id)?.state !== "online");
  for (const host of back) rememberTails(host.id);
  const gone = state.groups.filter((g) => g.host !== undefined && !hosts.some((h) => h.id === g.host));
  for (const g of gone) applyEvent({ kind: "group_removed", group_id: g.id });
  const activeHostIds = new Set(hosts.map((h) => h.id));
  if (
    state.schedules.some((w) => {
      const { host } = groupRef(w.group_id);
      return host !== null && !activeHostIds.has(host);
    })
  ) {
    set((s) => ({
      schedules: s.schedules.filter((w) => {
        const { host } = groupRef(w.group_id);
        return host === null || activeHostIds.has(host);
      }),
    }));
  }
  if (back.length) {
    const keep = Object.entries(state.liveRuns).filter(
      ([, run]) => !back.some((h) => h.id === groupRef(run.group_id).host),
    );
    set({ liveRuns: Object.fromEntries(keep), runSeq: state.runSeq + 1 });
    void reload().catch((err) => fail(errorText(err)));
  }
}

// the window comes up on a group: what waited there is seen
whenBack(() => {
  if (state.active !== null && reading(state.active)) lookedAt(state.active);
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.active !== null) {
    if (reading(state.active)) markSeen(state.active);
    void refreshChanges(state.active);
  }
});

async function notify(groupId: number, m: Message, sound: boolean) {
  if (!inTauri) return;
  const g = state.groups.find((x) => x.id === groupId);
  const group = g ? chatName(state.groups, g) : "Quattro";
  const notice = {
    title: `${m.sender} · ${group}`,
    body: m.text.slice(0, 200),
    sound,
    place: { group: groupId, message: m.id },
  };
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("notify", { notice }).catch(() => undefined);
}
