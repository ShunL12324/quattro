// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";

import {
  type Api,
  type DaemonEvent,
  type Group,
  type Member,
  type Message,
  type RemoteHost,
  remoteKey,
  type Run,
} from "./api";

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
    remoteHosts: vi.fn(async (): Promise<RemoteHost[]> => []),
    conversation: vi.fn(async (id: number) => ({
      group: group(id),
      messages: lines[id] ?? [],
      members: [] as Member[],
      cards: [],
      asks: [],
    })),
    messages: vi.fn(async (): Promise<Message[]> => []),
    beginThread: async () => ({ group: { ...group(3), project: 1 }, message: message(17, 3) }),
    health: async () => ({}),
    paused: async () => ({}),
    remoteHost: async () => null,
    quota: async () => [],
    im: async () => [],
    imLang: vi.fn(async () => undefined),
  };
  actions.start(api as unknown as Api);
  connect(true);
  await vi.waitFor(() => expect(getState().loaded[1]).toBe(true));
  return { actions, getState, api, lines, emit, connect };
}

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
