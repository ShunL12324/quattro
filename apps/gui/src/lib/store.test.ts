// @vitest-environment happy-dom
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import {
  type Api,
  type Card,
  type DaemonEvent,
  type Group,
  type Member,
  type Message,
  type QuotaSnapshot,
  type RemoteHost,
  remoteKey,
  type Run,
} from "./api";
import type { useStore as storeHook } from "./store";

const group = (id: number): Group => ({ id, name: String(id), cwd: "", created_at: "" });
const message = (id: number, group_id = 2): Message => ({
  id,
  group_id,
  sender: "lee",
  kind: "chat",
  text: String(id),
  mentions: [],
  reply_to: null,
  attachments: [],
  created_at: "",
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// Use the real event stream callbacks and control when each daemon response arrives.
async function start() {
  vi.resetModules();
  localStorage.removeItem("quattro.seen");
  localStorage.removeItem("quattro.closings");
  const { actions, getState } = await import("./store");
  let emit!: (event: DaemonEvent) => void;
  let connect!: (online: boolean) => void;
  const lines: Record<number, Message[]> = {};
  const api = {
    events: (onEvent: typeof emit, onState: typeof connect) => {
      emit = onEvent;
      connect = onState;
      return () => {};
    },
    groups: vi.fn(async (_host: number | null) => [group(1), group(2)]),
    changes: vi.fn(async () => ({ roots: [] })),
    remoteHosts: vi.fn(async (): Promise<RemoteHost[]> => []),
    memberAction: vi.fn(
      async (_group: number, name: string) => ({ id: 1, group_id: 2, name, status: "idle" }) as Member,
    ),
    conversation: vi.fn(async (id: number) => ({
      group: group(id),
      messages: lines[id] ?? [],
      members: [] as Member[],
      cards: [],
      asks: [],
    })),
    messages: vi.fn(async (): Promise<Message[]> => []),
    asks: async (_id: number): Promise<Message[]> => [],
    post: vi.fn(async (id: number, text: string): Promise<Message> => ({ ...message(10, id), sender: "boss", text })),
    beginThread: async () => ({ group: { ...group(3), project: 1 }, message: message(17, 3) }),
    health: async () => ({}),
    paused: async () => ({}),
    remoteHost: async () => null,
    quota: async () => [],
    im: async () => [],
    imLang: vi.fn(async () => undefined),
    wakeups: vi.fn(async () => []),
    cancelWakeup: vi.fn(async () => undefined),
  };
  actions.start(api as unknown as Api);
  connect(true);
  await vi.waitFor(() => expect(getState().loaded[1]).toBe(true));
  return { actions, getState, api, lines, emit, connect };
}

it("refreshes the active project only when opening Changes or Graph", async () => {
  const { actions, api, emit, getState } = await start();
  emit({ kind: "group", group: { ...group(1), cwd: "/project" } });
  await vi.waitFor(() => expect(getState().changes[1]?.cwd).toBe("/project"));
  api.changes.mockClear();
  for (const tab of ["files", "library", "settings"] as const) actions.showTab(tab);
  expect(api.changes).not.toHaveBeenCalled();
  actions.showTab("changes");
  expect(api.changes).toHaveBeenCalledTimes(1);
  actions.showTab("graph");
  expect(api.changes.mock.calls).toEqual([
    [1, true],
    [1, true],
  ]);
  expect(getState().panelTab).toBe("graph");
});

it("counts a question once when its thread was merged into another, with neither of them open", async () => {
  const { getState, api, emit } = await start();
  const open: Record<number, Message[]> = {};
  api.asks = async (id) => open[id] ?? [];
  const waiting = () => getState().groups.map((g) => g.waiting ?? 0);
  const [from, into] = [3, 4];
  for (const id of [from, into]) emit({ kind: "group", group: { ...group(id), project: 1 } });
  const ask: Message = { ...message(20, from), kind: "ask" };
  open[from] = [ask];
  emit({ kind: "message", group_id: from, message: ask });
  await vi.waitFor(() => expect(waiting()).toEqual([0, 0, 1, 0]));

  // what the daemon says after a merge: the question as it stands there now, and the one asked again
  const again: Message = { ...ask, id: 21, group_id: into, meta: { moved_from: { thread: from, message: 20 } } };
  open[from] = [];
  open[into] = [again];
  emit({
    kind: "message",
    group_id: from,
    message: { ...ask, kind: "chat", meta: { moved_to: { thread: into, message: 21 } } },
  });
  emit({ kind: "message", group_id: into, message: again });
  await vi.waitFor(() => expect(waiting()).toEqual([0, 0, 0, 1]));
  expect(getState().active).toBe(1);
});

it("reopens settings on the default page after a specific section was closed", async () => {
  const { actions, getState } = await start();
  actions.appSettings("engines");
  expect(getState().appSettings).toBe("engines");
  actions.appSettings(false);
  expect(getState().appSettings).toBeNull();
  actions.appSettings(true);
  expect(getState().appSettings).toBe("appearance");
});

it("syncs channel language once through the current client after a restart", async () => {
  const { actions, api } = await start();
  const { initI18n, setLocalePref } = await import("../i18n");
  await initI18n("en");
  const replacement = {
    ...api,
    im: async () => [
      { id: "first", lang: "en" },
      { id: "second", lang: "zh-CN" },
    ],
    imLang: vi.fn(async () => undefined),
  };
  actions.start(replacement as unknown as Api);
  await vi.waitFor(() => expect(replacement.imLang).toHaveBeenCalledWith("second", "en"));
  await setLocalePref("zh-CN");
  expect(replacement.imLang.mock.calls).toEqual([
    ["second", "en"],
    ["first", "zh-CN"],
  ]);
  expect(api.imLang).not.toHaveBeenCalled();
});

it("keeps older history reachable when a live message hides a gap in an inactive chat", async () => {
  const { actions, getState, lines, connect, emit, api } = await start();
  lines[2] = [message(10)];
  await actions.select(2);
  const old = deferred<Message[]>();
  api.messages.mockReturnValueOnce(old.promise);
  const stale = actions.loadOlder(2);
  await actions.select(1);
  connect(false);
  lines[2] = Array.from({ length: 200 }, (_, i) => message(12 + i));
  connect(true);
  emit({ kind: "message", group_id: 2, message: message(211) });
  await vi.waitFor(() => expect(api.conversation).toHaveBeenCalledTimes(4));
  await actions.select(2);
  old.resolve([message(9)]);
  await stale;
  expect(getState().messages[2][0].id).toBe(12);
  api.messages.mockResolvedValueOnce([message(10), message(11)]);
  await actions.loadOlder(2);
  expect(api.messages).toHaveBeenLastCalledWith(2, { before: 12, limit: 100 });
  expect(getState().messages[2].map((m) => m.id)).toEqual(Array.from({ length: 202 }, (_, i) => i + 10));
});

it("caches a late conversation without changing the newly selected project or reading the old one", async () => {
  const { actions, getState, api, lines } = await start();
  const old = deferred<Awaited<ReturnType<typeof api.conversation>>>();
  api.conversation.mockReturnValueOnce(old.promise);
  const late = actions.select(2);
  lines[1] = [message(5, 1)];
  await actions.select(1);
  const active = getState().messages[1];
  old.resolve({ group: group(2), members: [], asks: [], cards: [], messages: [message(10)] });
  await late;
  expect(getState().active).toBe(1);
  expect(getState().messages[1]).toBe(active);
  expect(getState().messages[2]).toEqual([message(10)]);
  expect(getState().seen[2]).toBeUndefined();
});

it("discards a conversation that started before reconnect even for the same project", async () => {
  const { actions, getState, api, lines, connect } = await start();
  const old = deferred<Awaited<ReturnType<typeof api.conversation>>>();
  api.conversation.mockReturnValueOnce(old.promise);
  const late = actions.select(1);
  connect(false);
  lines[1] = [message(25, 1)];
  connect(true);
  await vi.waitFor(() => expect(getState().messages[1]).toEqual(lines[1]));
  const current = getState().messages[1];
  old.resolve({ group: { ...group(1), name: "stale" }, members: [], asks: [], cards: [], messages: [message(19, 1)] });
  await late;
  expect(getState().messages[1]).toBe(current);
  expect(getState().groups[0].name).toBe("1");
});

it("keeps the same optimistic row when the event precedes the post response", async () => {
  const { actions, api, getState, emit } = await start();
  const pending = deferred<Message>();
  api.post.mockReturnValueOnce(pending.promise);
  const sending = actions.send(1, "Hello", []);
  const local = getState().sending[1][0].id;
  await vi.waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
  const sent = { ...message(21, 1), sender: "boss", text: "Hello" };
  emit({ kind: "message", group_id: 1, message: sent });
  expect(getState().sending[1]).toEqual([]);
  expect(getState().messages[1]).toEqual([{ ...sent, local }]);
  pending.resolve(sent);
  await sending;
  expect(getState().messages[1]).toEqual([{ ...sent, local }]);
});

it("cancels only the removed project's uploads and ignores their late progress", async () => {
  const { actions, getState, emit } = await start();
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  try {
    const kept = { id: 1, name: "a", image: true, size: 4, preview: "blob:a", cancel: vi.fn() };
    const gone = { ...kept, id: 2, preview: "blob:b", cancel: vi.fn() };
    actions.draft(1, { files: [kept] });
    actions.draft(2, { files: [gone] });
    emit({ kind: "group_removed", group_id: 2 });
    actions.upload(2, { progress: 100 });
    expect(gone.cancel).toHaveBeenCalledTimes(1);
    expect(kept.cancel).not.toHaveBeenCalled();
    expect(revoke.mock.calls).toEqual([["blob:b"]]);
    expect(getState().drafts[2]).toBeUndefined();
    expect(getState().drafts[1].files).toEqual([kept]);
  } finally {
    revoke.mockRestore();
  }
});

const host: RemoteHost = { id: 8, address: "", name: "Laptop", state: "online", since: "", error: null };

it("preserves live changes and still imports missed messages while a paired computer responds", async () => {
  const { actions, api, emit, getState } = await start();
  const remote = deferred<Group[]>();
  api.remoteHosts.mockResolvedValue([host]);
  api.groups
    .mockResolvedValueOnce([group(1), { ...group(2), last_message_id: 9, unread_ids: [8, 9], title: "Renamed" }])
    .mockReturnValueOnce(remote.promise);
  const reload = actions.reload();
  await vi.waitFor(() => expect(api.groups).toHaveBeenCalledWith(host.id, 100));
  emit({ kind: "shares", group_id: 2, shares: [{ threads: [2, 3], files: 5 }] });
  emit({ kind: "message", group_id: 2, message: message(10) });
  emit({ kind: "group", group: group(3) });
  remote.resolve([]);
  await reload;
  expect(getState().groups.map((g) => g.id)).toEqual([1, 2, 3]);
  expect(getState().groups[1]).toMatchObject({ shares: [{ files: 5 }], last_message_id: 10, title: "Renamed" });
  expect(getState().unread[2]).toBe(3);
});

it("deduplicates fallback unread IDs and preserves a new thread while an older host is counting", async () => {
  const { actions, api, emit, getState } = await start();
  const pending = deferred<Message[]>();
  api.messages.mockReturnValueOnce(pending.promise);
  api.groups.mockResolvedValueOnce([group(1), { ...group(2), last_message_id: 10 }]);
  await actions.reload();
  emit({ kind: "message", group_id: 2, message: message(11) });
  emit({ kind: "message", group_id: 2, message: message(12) });
  emit({ kind: "group", group: group(3) });
  emit({ kind: "message", group_id: 3, message: message(13, 3) });
  pending.resolve([message(10), message(11)]);
  await vi.waitFor(() => expect(getState().unread[2]).toBe(3));
  expect(getState().unread[3]).toBe(1);
});

it("ignores an older reload finishing after a newer one", async () => {
  const { actions, api, getState } = await start();
  const slow = deferred<Group[]>();
  api.groups.mockReturnValueOnce(slow.promise);
  const first = actions.reload();
  await actions.reload();
  slow.resolve([group(1)]);
  await first;
  expect(getState().groups.map((g) => g.id)).toEqual([1, 2]);
});

const run: Run = {
  id: 3,
  group_id: 2,
  member_id: 7,
  member: "lee",
  status: "running",
  engine: "claude",
  started_at: "",
  ended_at: null,
  steps: 0,
  files: [],
  log_path: "",
  error: null,
};

it("forgets live runs and refreshes open histories after an end event was missed", async () => {
  const { getState, emit, connect } = await start();
  emit({ kind: "run", group_id: 2, run });
  expect(getState().liveRuns["2:lee"]).toEqual(run);
  const seq = getState().runSeq;
  connect(false);
  connect(true);
  expect(getState().liveRuns).toEqual({});
  expect(getState().runSeq).toBeGreaterThan(seq);
});

it("removes the dismissed member's work, wait and run while keeping other members", async () => {
  const { getState, emit } = await start();
  emit({ kind: "group", group: { ...group(2), at_work: ["lee", "jo"], waited_for: ["sam", "kim"] } });
  emit({ kind: "run", group_id: 2, run });
  emit({ kind: "member_removed", group_id: 2, name: "lee" });
  emit({ kind: "member_removed", group_id: 2, name: "sam" });
  expect(getState().groups[1]).toMatchObject({ at_work: ["jo"], waited_for: ["kim"] });
  expect(getState().liveRuns).toEqual({});
});

it("clears only the deleted chat's waiting count and forgets the rest when its host goes", async () => {
  const { actions, getState, emit } = await start();
  await actions.prepareGroup(2);
  const paired = remoteKey(host.id, 1);
  emit({ kind: "group", group: { ...group(paired), host: host.id } });
  for (const id of [2, paired])
    emit({ kind: "message", group_id: id, message: { ...message(42, id), mentions: ["boss"] } });
  expect(Object.values(getState().attention)).toEqual([1, 1]);
  emit({ kind: "group_removed", group_id: 2 });
  expect(getState().attention).toEqual({ [paired]: 1 });
  expect(getState().unread[2]).toBeUndefined();
  expect(getState().preparedChats).not.toContain(2);
  expect(getState().asks[2]).toBeUndefined();
  emit({ kind: "remote_hosts", hosts: [] });
  expect(getState().attention).toEqual({});
});

it("takes a moved task out of the list of the chat it left, on the same computer only", async () => {
  const { getState, emit } = await start();
  const card = (group_id: number, id = 5) => ({ id, group_id, title: "Links" }) as Card;
  const listed = (chat: number) => getState().cards[chat]?.map((c) => c.id);
  const told = (c: Card): DaemonEvent => ({ kind: "card", group_id: c.group_id, card: c });
  emit(told(card(1)));
  emit(told(card(1, 6)));
  emit({ kind: "remote_event", host: host.id, event: told(card(1)) });
  emit(told(card(2)));
  expect([listed(1), listed(2), listed(remoteKey(host.id, 1))]).toEqual([[6], [5], [5]]);

  // a move that failed: it is back, and the thread that never began goes
  emit(told(card(1)));
  emit({ kind: "group_removed", group_id: 2 });
  expect([listed(1), listed(2)]).toEqual([[5, 6], undefined]);
});

it("keeps what tasks did while their lists were being read, and goes on after a chat was removed meanwhile", async () => {
  const { actions, getState, api, emit } = await start();
  const card = (group_id: number, id: number, title = "Links") => ({ id, group_id, title, updated_at: title }) as Card;
  const told = (c: Card): DaemonEvent => ({ kind: "card", group_id: c.group_id, card: c });
  const listed = (chat: number) => getState().cards[chat]?.map((c) => `${c.id} ${c.title}`);
  emit({ kind: "group", group: { ...group(3), project: 1 } });
  const lists = [1, 2, 3, 4].map(() => deferred<Card[]>());
  let next = 0;
  Object.assign(api, { cards: () => lists[next++].promise });

  // a first read of the project: task 4 moves away, task 6 changes
  let read = actions.loadProjectCards(1);
  emit(told(card(3, 4)));
  emit(told(card(1, 6, "New")));
  lists[0].resolve([card(1, 4), card(1, 5), card(1, 6)]);
  lists[1].resolve([]);
  await read;
  expect([listed(1), listed(3)]).toEqual([["5 Links", "6 New"], ["4 Links"]]);

  // a read of the chat itself
  const chat = deferred<Awaited<ReturnType<typeof api.conversation>>>();
  api.conversation.mockReturnValueOnce(chat.promise);
  read = actions.select(1);
  emit(told(card(3, 5)));
  const cards = [card(1, 5), card(1, 6, "New")] as never[];
  chat.resolve({ group: group(1), members: [], asks: [], messages: [], cards });
  await read;
  expect([listed(1), listed(3)]).toEqual([["6 New"], ["4 Links", "5 Links"]]);

  // a thread removed while it is read stays away, and the next change arrives
  read = actions.loadProjectCards(1);
  emit({ kind: "group_removed", group_id: 3 });
  lists[2].resolve([card(1, 6, "New")]);
  lists[3].resolve([card(3, 4)]);
  await read;
  expect(Object.keys(getState().cards)).not.toContain("3");
  emit(told(card(1, 7)));
  expect(listed(1)).toContain("7 Links");
});

it("says nothing of a thread removed while it is read, and still brings the other lists", async () => {
  const { actions, getState, api, emit } = await start();
  const thread = { ...group(3), project: 1 };
  const other = { id: 5, group_id: 1, title: "Links", updated_at: "1" } as Card;
  let removed = () => {};
  Object.assign(api, {
    cards: async (id: number) => {
      if (id !== 3) return [other];
      removed();
      throw new Error("no project 3");
    },
  });
  const remove = () => emit({ kind: "group_removed", group_id: 3 });

  // the removal is told before the read fails
  emit({ kind: "group", group: thread });
  removed = remove;
  await actions.loadProjectCards(1);
  expect(getState().error).toBeNull();
  expect(getState().cards[1]).toEqual([other]);

  // the read fails first: the notice goes with the thread
  emit({ kind: "group", group: thread });
  removed = () => {};
  await actions.loadProjectCards(1);
  expect(getState().error).toContain("no project 3");
  remove();
  expect(getState().error).toBeNull();

  // another notice stays
  emit({ kind: "group", group: thread });
  await actions.loadProjectCards(1);
  actions.fail("Disk full");
  remove();
  expect(getState().error).toBe("Disk full");
});

it("keeps this computer's allowance when a paired computer tells its own", async () => {
  const { getState, emit } = await start();
  const allowance = (plan: string): QuotaSnapshot => ({
    engine: "claude",
    plan,
    credits: null,
    windows: [],
    limited: false,
    limited_until: null,
    observed_at: "2026-12-29T00:00:00Z",
  });
  emit({ kind: "quota", snapshot: allowance("own") });
  emit({ kind: "remote_event", host: host.id, event: { kind: "quota", snapshot: allowance("paired") } });
  expect(getState().quota.claude?.plan).toBe("own");
});

const member: Member = {
  id: 7,
  group_id: 1,
  name: "lee",
  title: "Review",
  role: "",
  engine: "claude",
  model: null,
  effort: null,
  instructions: "",
  is_lead: false,
  session_id: null,
  status: "working",
  activity: "checking",
  cursor: 0,
  created_at: "",
};

function Probe({ useStore }: { useStore: typeof storeHook }) {
  useStore((s) => s);
  return null;
}

it("publishes exactly once after all changes in a batch", async () => {
  const published = vi.fn<(snapshot: unknown) => void>();
  let off: (() => void) | undefined;
  // Observe the real subscription directly. React can fold several notifications into one render.
  const watch: typeof React.useSyncExternalStore = (subscribe, read) => {
    off = subscribe(() => published(read()));
    return read();
  };
  vi.doMock("react", async (original) => ({
    ...(await original<typeof React>()),
    useSyncExternalStore: watch,
  }));
  try {
    const { emit, getState } = await start();
    const { useStore } = await import("./store");
    vi.useFakeTimers();
    renderToStaticMarkup(React.createElement(Probe, { useStore }));
    emit({ kind: "member", group_id: 1, member });
    expect(published).toHaveBeenCalledTimes(1);
    const first = getState();
    emit({ kind: "member", group_id: 1, member: { ...member, activity: "reading" } });
    emit({ kind: "run", group_id: 2, run });
    emit({ kind: "member", group_id: 1, member: { ...member, activity: "writing" } });
    expect(getState()).toBe(first);
    vi.advanceTimersByTime(400);
    expect(published).toHaveBeenCalledTimes(2);
    expect(published).toHaveBeenLastCalledWith(getState());
    expect(getState().members[1][0].activity).toBe("writing");
    expect(getState().liveRuns["2:lee"]).toEqual(run);
    expect(getState().messages).toBe(first.messages);
  } finally {
    off?.();
    vi.doUnmock("react");
    vi.useRealTimers();
  }
});

it("keeps the draft roster and an open profile in sync until the thread begins", async () => {
  const { actions, emit, getState } = await start();
  actions.newThread(1);
  const draft = getState().groups.find((g) => g.draft)!;
  await vi.waitFor(() => expect(getState().loaded[draft.id]).toBe(true));
  emit({ kind: "member", group_id: 1, member });
  expect(getState().members[draft.id]).toMatchObject([{ name: "lee", status: "idle", activity: "" }]);
  expect(getState().members[1][0].status).toBe("working");
  actions.openMember("lee");
  emit({ kind: "member_renamed", group_id: 1, from: "lee", to: "jo" });
  expect(getState().member).toEqual({ group: draft.id, name: "jo" });
  expect(getState().members[draft.id][0].name).toBe("jo");
  emit({ kind: "member_removed", group_id: 1, name: "jo" });
  expect(getState().members[draft.id]).toEqual([]);
  await actions.beginThread(draft, "Go", [], (d) => d);
  expect(getState().members[draft.id]).toBeUndefined();
});

it("keeps an edit received while the draft is loading and ignores an unrelated project", async () => {
  const { actions, api, emit, getState } = await start();
  emit({ kind: "member", group_id: 1, member });
  const old = deferred<Awaited<ReturnType<typeof api.conversation>>>();
  api.conversation.mockReturnValueOnce(old.promise);
  actions.newThread(1);
  const draft = getState().active!;
  emit({ kind: "member_renamed", group_id: 1, from: "lee", to: "jo" });
  emit({ kind: "member_renamed", group_id: 2, from: "jo", to: "kim" });
  old.resolve({ group: group(1), members: [member], cards: [], messages: [], asks: [] });
  await vi.waitFor(() => expect(getState().loaded[draft]).toBe(true));
  expect(getState().members[draft]).toMatchObject([{ name: "jo", status: "idle" }]);
});

it("clears a waiting count if a deletion was missed while disconnected", async () => {
  const { actions, getState, emit, api } = await start();
  emit({ kind: "message", group_id: 2, message: { ...message(42), mentions: ["boss"] } });
  expect(getState().attention[2]).toBe(1);
  api.groups.mockResolvedValueOnce([group(1)]);
  await actions.reload();
  expect(getState().attention).toEqual({});
});

it("applies the four message kinds consistently to unread counts, alerts, and last_at", async () => {
  const { actions, getState, emit, api } = await start();
  const pending = deferred<Message[]>();
  api.messages.mockReturnValueOnce(pending.promise);
  api.groups.mockResolvedValueOnce([group(1), { ...group(2), last_message_id: 20, last_at: "2026-12-27T10:00:00Z" }]);
  await actions.reload();
  // Fallback unread counts chat, ask, and system from others, but excludes boss and aside.
  pending.resolve([
    { ...message(15), kind: "chat" },
    { ...message(16), kind: "ask" },
    { ...message(17), kind: "system", sender: "system" },
    { ...message(18), kind: "aside" },
    { ...message(19), kind: "chat", sender: "boss" },
  ]);
  await vi.waitFor(() => expect(getState().unread[2]).toBe(3));

  // Live system notice updates unread, not attention or last_line; live aside updates last_line without last_at or unread.
  emit({
    kind: "message",
    group_id: 2,
    message: {
      ...message(21),
      kind: "system",
      sender: "system",
      mentions: ["boss"],
      created_at: "2026-12-27T10:01:00Z",
    },
  });
  expect(getState().unread[2]).toBe(4);
  expect(getState().attention[2] ?? 0).toBe(0);

  emit({
    kind: "aside",
    group_id: 2,
    message: { ...message(22), kind: "aside", text: "working", created_at: "2026-12-27T10:02:00Z" },
  });
  expect(getState().unread[2]).toBe(4);
  expect(getState().groups.find((g) => g.id === 2)?.last_at).toBe("2026-12-27T10:00:00Z");

  // Live ask triggers attention even without an explicit @boss mention.
  emit({
    kind: "message",
    group_id: 2,
    message: { ...message(23), kind: "ask", mentions: [], created_at: "2026-12-27T10:03:00Z" },
  });
  expect(getState().unread[2]).toBe(5);
  expect(getState().attention[2]).toBe(1);
  expect(getState().groups.find((g) => g.id === 2)?.last_at).toBe("2026-12-27T10:03:00Z");
});

it("shows one view of the panel at a time, several from its menu, and keeps both over a restart", async () => {
  const { actions, getState } = await start();
  const on = () => Object.entries(getState().panelViews).flatMap(([v, shown]) => (shown ? [v] : []));
  actions.choosePlace("members");
  expect(on()).toEqual(["members"]);
  actions.choosePlace("library");
  expect([on(), getState().panelTab]).toEqual([["project"], "library"]);

  actions.toggleView("tasks");
  expect(on().sort()).toEqual(["project", "tasks"]);
  actions.choosePlace("tasks");
  expect(on()).toEqual(["tasks"]);
  // the last one stays
  actions.toggleView("tasks");
  expect(on()).toEqual(["tasks"]);

  actions.choosePlace("files");
  actions.setTaskView("thread", "map");
  vi.resetModules();
  const again = (await import("./store")).getState();
  expect(again.panelViews).toEqual({ members: false, tasks: false, project: true });
  expect(again.panelTab).toBe("files");
  expect(again.taskViews).toEqual({ main: "map", thread: "map" });
  localStorage.removeItem("quattro.panel");
  localStorage.removeItem("quattro.taskViews");
});

it("falls back cleanly when persisted localStorage values are null, arrays, or wrong types", async () => {
  vi.resetModules();
  localStorage.setItem("quattro.seen", "null");
  localStorage.setItem("quattro.panel", '["members"]');
  localStorage.setItem("quattro.taskViews", "3");
  const { getState } = await import("./store");
  expect(getState().seen).toEqual({});
  expect(getState().panelViews).toEqual({ members: false, tasks: true, project: false });
  expect(getState().taskViews).toEqual({ main: "map", thread: "list" });

  vi.resetModules();
  localStorage.setItem("quattro.seen", '{"1":42,"bad":"nope","2":null}');
  localStorage.setItem("quattro.panel", '{"members":false,"tasks":false,"project":false,"tab":"nowhere"}');
  localStorage.setItem("quattro.taskViews", '{"main":"list","thread":"tree"}');
  const reloaded = await import("./store");
  expect(reloaded.getState().seen).toEqual({ 1: 42 });
  expect(reloaded.getState().panelViews).toEqual({ members: false, tasks: true, project: false });
  expect(reloaded.getState().panelTab).toBe("changes");
  expect(reloaded.getState().taskViews).toEqual({ main: "list", thread: "list" });

  localStorage.removeItem("quattro.seen");
  localStorage.removeItem("quattro.panel");
  localStorage.removeItem("quattro.taskViews");
});

it("keeps retrying while queued and clears it once the new turn starts, ends, or fails", async () => {
  const { actions, getState, emit, api } = await start();
  const pending = deferred<Member>();
  api.memberAction.mockReturnValueOnce(pending.promise);

  const call = actions.retryMember(2, "ravi", { messageId: 9, runId: 71 });
  expect(getState().retrying["2:ravi"]).toMatchObject({ messageId: 9, runId: 71, accepted: false });

  // Stale error member event arriving before retry resolves does not clear retrying
  emit({ kind: "member", group_id: 2, member: { id: 1, group_id: 2, name: "ravi", status: "error" } as Member });
  expect(getState().retrying["2:ravi"]).toBeDefined();

  // Daemon accepts retry and sets member idle while turn stays queued
  pending.resolve({ id: 1, group_id: 2, name: "ravi", status: "idle" } as Member);
  await call;
  emit({ kind: "member", group_id: 2, member: { id: 1, group_id: 2, name: "ravi", status: "idle" } as Member });
  expect(getState().retrying["2:ravi"]).toMatchObject({ messageId: 9, runId: 71, accepted: true });

  // A stray event for the old failed run does not clear retrying
  emit({
    kind: "run",
    group_id: 2,
    run: { id: 71, group_id: 2, member: "ravi", status: "failed", ended_at: "2027-01-01T00:00:00Z" } as Run,
  });
  expect(getState().retrying["2:ravi"]).toBeDefined();

  // When a new turn starts, retrying clears (batched after the preceding member event)
  emit({
    kind: "run",
    group_id: 2,
    run: { id: 72, group_id: 2, member: "ravi", status: "running" } as Run,
  });
  await vi.waitFor(() => expect(getState().retrying["2:ravi"]).toBeUndefined());

  // Also clears when a new turn ends directly without a running event, or when retry fails
  await actions.retryMember(2, "ravi", { messageId: 10, runId: 72 });
  expect(getState().retrying["2:ravi"]?.accepted).toBe(true);
  emit({
    kind: "run",
    group_id: 2,
    run: { id: 73, group_id: 2, member: "ravi", status: "ok", ended_at: "2027-01-01T00:01:00Z" } as Run,
  });
  expect(getState().retrying["2:ravi"]).toBeUndefined();

  api.memberAction.mockRejectedValueOnce(new Error("offline"));
  await actions.retryMember(2, "ravi", { messageId: 11, runId: 73 });
  expect(getState().retrying["2:ravi"]).toBeUndefined();
});

it("tracks waiting auto-retry members in group.retrying instead of group.failed, and clears on removal", async () => {
  const { getState, emit } = await start();
  const at = "2027-01-01T14:35:00Z";
  emit({
    kind: "member",
    group_id: 2,
    member: { ...member, group_id: 2, status: "error", retry: { n: 1, of: 5, at } },
  });
  expect(getState().groups.find((g) => g.id === 2)?.failed ?? []).toEqual([]);
  expect(getState().groups.find((g) => g.id === 2)?.retrying).toEqual([{ name: "lee", at }]);

  // once the last try fails (retry: null), the member moves to failed and leaves retrying
  emit({
    kind: "member",
    group_id: 2,
    member: { ...member, group_id: 2, status: "error", retry: null },
  });
  await vi.waitFor(() => {
    expect(getState().groups.find((g) => g.id === 2)?.failed).toEqual(["lee"]);
    expect(getState().groups.find((g) => g.id === 2)?.retrying).toEqual([]);
  });

  // removing a waiting member clears retrying
  emit({
    kind: "member",
    group_id: 2,
    member: { ...member, group_id: 2, status: "error", retry: { n: 2, of: 5, at } },
  });
  emit({ kind: "member_removed", group_id: 2, name: "lee" });
  await vi.waitFor(() => {
    expect(getState().groups.find((g) => g.id === 2)?.retrying).toEqual([]);
  });
});

it("reads a closed thread's tasks once, also when a change to one of them came first", async () => {
  const { actions, getState, api, emit } = await start();
  const card = (id: number) => ({ id, group_id: 3, title: "Links", updated_at: "1" }) as Card;
  const cards = vi.fn(() => Promise.resolve([card(5), card(6)]));
  Object.assign(api, { cards });
  emit({ kind: "group", group: { ...group(3), project: 1, closed_at: "2026-12-31T10:00:00Z" } });
  emit({ kind: "card", group_id: 3, card: card(6) });
  await actions.loadClosedCards(1);
  expect(getState().cards[3].map((c) => c.id)).toEqual([5, 6]);
  await actions.loadClosedCards(1);
  expect(cards).toHaveBeenCalledOnce();
});

it("keeps a new result in its place while the boss is in its thread, and knows who closed one", async () => {
  const { actions, getState, api, emit } = await start();
  const { arrange } = await import("./threads");
  const { lastReadOf } = await import("./store");
  const at = (hour: number) => `2026-12-31T${hour}:00:00Z`;
  const thread = (id: number, more: Partial<Group> = {}) =>
    emit({ kind: "group", group: { ...group(id), project: 1, last_message_id: 40, ...more } });
  const places = () => {
    const s = getState();
    const threads = s.groups.filter((g) => g.project === 1);
    return Object.fromEntries(arrange(threads, lastReadOf(s), s.stay).map((r) => [r.id, r.part]));
  };
  const reached = { text: "Live", message: 40, by: "lee", at: at(10) };
  const work = {
    state: "idle",
    owner: "lee",
    holders: [],
    waiting_on: [],
    after: [],
    reached,
  } as unknown as Group["work"];
  Object.assign(api, { closeThread: vi.fn(async () => undefined) });
  const read = api.conversation.getMockImplementation()!;
  api.conversation.mockImplementation(async (id) => ({
    ...(await read(id)),
    group: getState().groups.find((g) => g.id === id)!,
  }));

  thread(3, { work });
  thread(4, { closed_at: at(11), result: "Live" });
  expect(places()).toEqual({ 3: "result", 4: "result" });
  await actions.select(3);
  await vi.waitFor(() => expect(getState().seen[3]).toBe(40));
  expect(places()).toEqual({ 3: "result", 4: "result" });
  // closed by its owner meanwhile: read already, and it still does not move
  thread(3, { work, closed_at: at(12), result: "Live" });
  expect(places()[3]).toBe("result");
  await actions.select(4);
  expect(places()).toEqual({ 3: "closed", 4: "result" });
  await actions.select(1);
  expect(places()).toEqual({ 3: "closed", 4: "closed" });
  // over a restart too
  expect(JSON.parse(localStorage.getItem("quattro.closings")!)).toEqual({
    since: { 0: "" },
    read: { 3: at(12), 4: at(11) },
  });

  // one the boss closes is no news to them, and goes at once, also from the open thread
  for (const open of [1, 5]) {
    thread(5, { closed_at: null });
    await actions.select(open);
    await actions.closeThread(5);
    thread(5, { closed_at: at(13 + open), result: "Done" });
    expect(places()[5]).toBe("closed");
  }
  emit({ kind: "group_removed", group_id: 5 });
  expect(getState().closings.read).toEqual({ 3: at(12), 4: at(11) });
});

it("shows as new what came out in the open thread while the window was away", async () => {
  const { actions, getState, emit } = await start();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  emit({ kind: "group", group: { ...group(3), project: 1 } });
  await actions.select(3);
  expect(getState().stay?.part).toBe("quiet");
  hidden.mockReturnValue(true);
  emit({
    kind: "group",
    group: { ...group(3), project: 1, closed_at: "2026-12-31T10:00:00Z", result: "Live" },
  });
  expect(getState().closings.read).toEqual({});
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(getState().stay?.part).toBe("result");
  expect(getState().closings.read[3]).toBe("2026-12-31T10:00:00Z");
  hidden.mockRestore();
});
