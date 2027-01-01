import {
  type Card,
  type DaemonEvent,
  errorText,
  type Group,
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
import { noticeOf } from "../notice";
import { initialPrefs, shouldNotifyMessage } from "../prefs";
import { renamed } from "../rename";
import { chatName, mainOf, partOf } from "../threads";
import { inProject, refreshChanges } from "./changes";
import { lastSent } from "./composer";
import { closingRead, loadGroup, lookedAt, markSeen, reading, select } from "./conversations";
import { olderInFlight, rememberTails, unjoined } from "./history";
import {
  arrived,
  lineOf,
  listed,
  liveKey,
  sortMembers,
  upsert,
  waitsOn,
  whole,
  withName,
  withRetrying,
  withRun,
} from "./merge";
import { moveFold, panelFor } from "./panel";
import { reload, UNREAD_CAP } from "./projects";
import { refreshSchedules } from "./schedules";
import { fail, failReading, forgetFailedRead, type RetryingMember, saveClosings, SEEN_KEY, set, state } from "./state";
import { cardChanged, refreshAsks } from "./tasks";

function withoutRetrying(retrying: Record<string, RetryingMember>, key: string): Record<string, RetryingMember> {
  if (!(key in retrying)) return retrying;
  const { [key]: _gone, ...rest } = retrying;
  return rest;
}

/** Threads the boss closes in this window, until the daemon says so. */
const closedHere = new Set<number>();
export async function closeThread(id: number, force = false) {
  closedHere.add(id);
  try {
    await state.api?.closeThread(id, true, force);
  } catch (err) {
    closedHere.delete(id);
    throw err;
  }
}

/** A closing that is no news: the boss closed it here, or has read the result it closes with. */
function knownClosing(g: Group, prev: Group | undefined) {
  const { id, closed_at } = g;
  if (!closed_at || closed_at === prev?.closed_at) return;
  const told = prev?.work?.reached;
  const known = told && told.text === g.result && told.message <= (state.seen[id] ?? 0);
  if (known || closedHere.has(id)) closingRead(id, closed_at);
  if (closedHere.delete(id) && state.stay?.id === id) set({ stay: { ...state.stay, part: "closed" } });
}

function applyGroup(e: Extract<DaemonEvent, { kind: "group" }>) {
  const hadNone = state.active === null;
  const prev = state.groups.find((g) => g.id === e.group.id);
  const { id, closed_at } = e.group;
  knownClosing(e.group, prev);
  set((s) => ({ groups: upsert(s.groups, whole(e.group)) }));
  if (closed_at && reading(id) && !document.hidden) markSeen(id);
  if (hadNone) void select(e.group.id);
  if (inProject(e.group.id) && prev?.cwd !== e.group.cwd) void refreshChanges(e.group.id);
  if (
    prev &&
    (prev.closed_at !== e.group.closed_at || prev.name !== e.group.name || prev.title !== e.group.title) &&
    state.schedules.some((w) => w.group_id === e.group.id || w.project_id === e.group.id)
  ) {
    void refreshSchedules();
  }
}

function nextActiveAfterRemoval(groupId: number): number | null {
  const gone = state.groups.find((g) => g.id === groupId);
  const fallback =
    state.groups.find((g) => g.id === gone?.project) ??
    state.groups.find((g) => g.id !== groupId && g.project !== groupId);
  return fallback?.id ?? null;
}

function applyGroupRemoved(groupId: number) {
  unjoined.delete(groupId);
  olderInFlight.delete(groupId);
  lastSent.delete(groupId);
  pruneDecisionDrafts(groupId, []);
  forgetFailedRead(groupId);
  if (groupId in state.closings.read) {
    const { [groupId]: _closing, ...read } = state.closings.read;
    saveClosings({ ...state.closings, read });
  }
  const wasActive = state.active === groupId;
  const next = wasActive ? nextActiveAfterRemoval(groupId) : state.active;
  set((s) => {
    const { [groupId]: _m, ...messages } = s.messages;
    const { [groupId]: _mem, ...members } = s.members;
    const { [groupId]: _c, ...cards } = s.cards;
    const { [groupId]: _r, ...replyTo } = s.replyTo;
    const { [groupId]: left, ...drafts } = s.drafts;
    for (const f of left?.files ?? []) {
      f.cancel?.();
      if (f.preview) URL.revokeObjectURL(f.preview);
    }
    const { [groupId]: _chg, ...changes } = s.changes;
    const { [groupId]: _l, ...loaded } = s.loaded;
    const { [groupId]: _s, ...seen } = s.seen;
    const { [groupId]: _attention, ...attention } = s.attention;
    const { [groupId]: _unread, ...unread } = s.unread;
    const { [groupId]: _asks, ...asks } = s.asks;
    const { [groupId]: _sending, ...sending } = s.sending;
    const { [groupId]: _library, ...librarySeq } = s.librarySeq;
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
    return {
      attention,
      unread,
      asks,
      sending,
      librarySeq,
      preparedChats: s.preparedChats.filter((id) => id !== groupId),
      liveRuns: Object.fromEntries(Object.entries(s.liveRuns).filter(([, run]) => run.group_id !== groupId)),
      retrying: Object.fromEntries(Object.entries(s.retrying).filter(([key]) => !key.startsWith(`${groupId}:`))),
      groups: s.groups.filter((g) => g.id !== groupId),
      active: next,
      member: wasActive || s.member?.group === groupId ? null : s.member,
      changes,
      messages,
      members,
      cards,
      replyTo,
      drafts,
      loaded,
      seen,
      schedules: s.schedules.filter((w) => w.group_id !== groupId && w.project_id !== groupId),
    };
  });
  moveFold(groupId, null);
  if (wasActive && next !== null) {
    panelFor(next);
    void loadGroup(next).catch((err) => {
      if (state.active === next) failReading(next, errorText(err));
    });
  }
}

function alertForMessage(groupId: number, m: Message) {
  const { notify: notifyMode, notifySound } = initialPrefs();
  if (!shouldNotifyMessage(m, notifyMode)) return;
  if (document.hidden || !reading(groupId)) void notify(groupId, m, notifySound);
  const unfocused = !atWindow();
  if (unfocused || !reading(groupId)) {
    set((s) => ({ attention: { ...s.attention, [groupId]: (s.attention[groupId] ?? 0) + 1 } }));
  }
  if (unfocused) void requestAttention();
}

function applyMessage(groupId: number, m: Message) {
  // an @boss (asks carry one too) draws the boss's eye; only asks wait for a decision
  const toBoss = alertsBoss(m) && m.mentions.includes("boss");
  set((s) => {
    // one sent from here, whose answer is still on its way
    const mine = m.sender === "boss" ? s.sending[groupId]?.find((x) => x.text === m.text) : undefined;
    const fresh = m.id > (s.groups.find((g) => g.id === groupId)?.last_message_id ?? 0);
    let retrying = s.retrying;
    if (m.kind === "system") {
      const n = noticeOf(m);
      if (n?.code === "turn_failed") {
        const key = liveKey(groupId, n.params.member);
        if (retrying[key] && retrying[key].messageId !== m.id) retrying = withoutRetrying(retrying, key);
      }
    } else if (m.sender !== "boss") {
      const key = liveKey(groupId, m.sender);
      if (retrying[key]?.accepted) retrying = withoutRetrying(retrying, key);
    }
    return {
      ...arrived(s, groupId, m, mine),
      retrying,
      unread:
        fresh && countsAsUnread(m)
          ? { ...s.unread, [groupId]: Math.min((s.unread[groupId] ?? 0) + 1, UNREAD_CAP) }
          : s.unread,
      // Rail: newest id for unread, newest @boss for the "@" badge, open asks for the count.
      groups: listed(s.groups, groupId, (g) => (fresh && updatesLastLine(m) ? lineOf(m, g) : {})).map((g) =>
        g.id !== groupId || m.id <= (g.last_message_id ?? 0)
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
  // (a question is withdrawn when its thread is closed, or asked again where the thread went on: a plain message here
  // from then on)
  if (m.kind === "ask" || m.sender === "boss" || m.meta?.withdrawn || m.meta?.moved_to)
    void refreshAsks(groupId).catch(() => {});
  if (reading(groupId) && !document.hidden) markSeen(groupId);
  alertForMessage(groupId, m);
}

function applyMember(groupId: number, member: Member) {
  set((s) => {
    const key = liveKey(groupId, member.name);
    const entry = s.retrying[key];
    const clearRetry =
      !!entry &&
      (member.status === "working" || (entry.accepted && (member.status === "error" || member.status === "stopped")));
    return {
      members: { ...s.members, [groupId]: sortMembers(upsert(s.members[groupId], member)) },
      retrying: clearRetry ? withoutRetrying(s.retrying, key) : s.retrying,
      groups: listed(s.groups, groupId, (g) => ({
        at_work: withName(g.at_work, member.name, member.status === "working"),
        waited_for: withName(g.waited_for, member.name, waitsOn(member)),
        failed: withName(g.failed, member.name, member.status === "error" && !member.retry),
        retrying: withRetrying(
          g.retrying,
          member.name,
          member.status === "error" && member.retry ? member.retry.at : null,
        ),
        stopped: withName(g.stopped, member.name, member.status === "stopped"),
      })),
    };
  });
}

function applyMemberRemoved(groupId: number, name: string) {
  const key = liveKey(groupId, name);
  const { [key]: _run, ...liveRuns } = state.liveRuns;
  set((s) => ({
    liveRuns,
    retrying: withoutRetrying(s.retrying, key),
    schedules: s.schedules.filter((w) => !(w.group_id === groupId && w.member === name)),
    members: { ...s.members, [groupId]: (s.members[groupId] ?? []).filter((m) => m.name !== name) },
    groups: listed(s.groups, groupId, (g) => ({
      at_work: withName(g.at_work, name, false),
      waited_for: withName(g.waited_for, name, false),
      failed: withName(g.failed, name, false),
      retrying: withRetrying(g.retrying, name, null),
      stopped: withName(g.stopped, name, false),
    })),
  }));
}

function applyCard(groupId: number, event: Card) {
  const card = { ...event, body_left_out: false };
  cardChanged(groupId, card);
  const { host } = groupRef(groupId);
  set((s) => {
    // moved here from another chat: it leaves that one's list
    const left = Object.entries(s.cards)
      .filter(([id, list]) => {
        const chat = Number(id);
        return chat !== groupId && groupRef(chat).host === host && list.some((c) => c.id === card.id);
      })
      .map(([id, list]) => [id, list.filter((c) => c.id !== card.id)] as const);
    return {
      cards: {
        ...s.cards,
        ...Object.fromEntries(left),
        [groupId]: upsert(s.cards[groupId], card),
      },
    };
  });
}

function applyRun(e: Extract<DaemonEvent, { kind: "run" }>) {
  if (e.run.ended_at && inProject(mainOf(state.groups, e.group_id))) void refreshChanges(e.group_id);
  set((s) => {
    const key = liveKey(e.group_id, e.run.member);
    const entry = s.retrying[key];
    const clearRetry = !!entry && (e.run.status === "running" || e.run.id !== entry.runId);
    const goesOn = e.run.status === "running" && s.liveRuns[key]?.id === e.run.id;
    return {
      runSeq: goesOn ? s.runSeq : s.runSeq + 1,
      liveRuns: withRun(s.liveRuns, e.run),
      retrying: clearRetry ? withoutRetrying(s.retrying, key) : s.retrying,
    };
  });
}

function applyRemoteEvent(e: Extract<DaemonEvent, { kind: "remote_event" }>) {
  const inner = e.event;
  // a paired computer's own handing over, pause, IM, allowance and remote control are none of this app's business
  if (["draining", "pause", "im", "quota"].includes(inner.kind) || inner.kind.startsWith("remote")) return;
  applyEvent(remoteEvent(inner, e.host));
}

type EventDispatch = { [K in DaemonEvent["kind"]]: (e: Extract<DaemonEvent, { kind: K }>) => void };

const EVENT_DISPATCH: EventDispatch = {
  group: applyGroup,
  work: (e) => set((s) => ({ groups: listed(s.groups, e.group_id, () => ({ work: e.work })) })),
  shares: (e) => set((s) => ({ groups: listed(s.groups, e.group_id, () => ({ shares: e.shares })) })),
  group_removed: (e) => applyGroupRemoved(e.group_id),
  message: (e) => applyMessage(e.group_id, e.message),
  // nothing new to read: only a conversation already loaded takes it
  aside: (e) =>
    set((s) => ({
      messages: s.messages[e.group_id]
        ? { ...s.messages, [e.group_id]: upsert(s.messages[e.group_id], e.message) }
        : s.messages,
      groups: listed(s.groups, e.group_id, (g) => lineOf(e.message, g)),
    })),
  member: (e) => applyMember(e.group_id, e.member),
  member_renamed: (e) =>
    set((s) => ({
      ...renamed(s, e.group_id, e.from, e.to),
      schedules: s.schedules.map((w) =>
        w.group_id === e.group_id && w.member === e.from ? { ...w, member: e.to } : w,
      ),
    })),
  member_removed: (e) => applyMemberRemoved(e.group_id, e.name),
  card: (e) => applyCard(e.group_id, e.card),
  run: applyRun,
  draining: (e) => set({ draining: true, waitsFor: e.waits_for ?? [] }),
  pause: (e) => set({ pause: e.pause }),
  im: (e) => set({ im: e.channels }),
  quota: (e) => set((s) => ({ quota: { ...s.quota, [e.snapshot.engine]: e.snapshot } })),
  usage_settings: (e) => set({ usageSettings: e.settings }),
  remote_host: (e) => set({ remoteHost: e.host }),
  library: (e) => set((s) => ({ librarySeq: { ...s.librarySeq, [e.group_id]: (s.librarySeq[e.group_id] ?? 0) + 1 } })),
  wakeups_changed: () => void refreshSchedules(),
  remote_hosts: (e) => hostsChanged(e.hosts),
  // Animated in the 3D space via event observers; no store state changes.
  handed_back: () => {},
  remote_event: applyRemoteEvent,
};

export function applyEvent(e: DaemonEvent) {
  (EVENT_DISPATCH[e.kind] as (event: DaemonEvent) => void)(e);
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
    const keepRetrying = Object.entries(state.retrying).filter(([key]) => {
      const gid = Number(key.slice(0, key.indexOf(":")));
      return !back.some((h) => h.id === groupRef(gid).host);
    });
    set({
      liveRuns: Object.fromEntries(keep),
      retrying: Object.fromEntries(keepRetrying),
      runSeq: state.runSeq + 1,
    });
    void reload().catch((err) => fail(errorText(err)));
  }
}

// the window comes up on a group: what waited there is seen
whenBack(() => {
  if (state.active !== null && reading(state.active)) lookedAt(state.active);
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && state.active !== null) {
    if (reading(state.active)) {
      // what came out in the open thread while the window was away is new to the boss, too
      const g = state.groups.find((x) => x.id === state.active);
      if (state.stay && g?.project !== undefined && partOf(g, state) === "result")
        set({ stay: { ...state.stay, part: "result" } });
      markSeen(state.active);
    }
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
