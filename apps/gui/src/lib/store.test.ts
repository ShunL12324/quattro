// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";

import type { Api, DaemonEvent, Group, Message, RemoteHost } from "./api";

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
      members: [],
      cards: [],
      asks: [],
    })),
    messages: vi.fn(async (): Promise<Message[]> => []),
    health: async () => ({}),
    paused: async () => ({}),
    remoteHost: async () => null,
    quota: async () => [],
    im: async () => [],
  };
  actions.start(api as unknown as Api);
  connect(true);
  await vi.waitFor(() => expect(getState().loaded[1]).toBe(true));
  return { actions, getState, api, lines, emit, connect };
}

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
