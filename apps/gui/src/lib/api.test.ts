// A daemon that cannot be reached (handing over to a new version, restarting) is not an operation
// error (#card-181): reads wait for it and ask again; a change is reported in the app's language.
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  Api,
  ApiError,
  errorText,
  type Group,
  groupRef,
  relabel,
  remoteEvent,
  remoteGroup,
  remoteKey,
  REVIVE_AFTER_MS,
  REVIVE_EVERY_MS,
  shouldRevive,
  sibling,
  type ThreadWork,
  unreachable,
} from "./api";

const ok = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());

describe("a daemon that cannot be reached", () => {
  it("is told apart from other errors", () => {
    expect(unreachable(new TypeError("Failed to fetch"))).toBe(true);
    expect(unreachable(new ApiError(null, {}, "no such group"))).toBe(false);
    expect(unreachable(new Error("boom"))).toBe(false);
  });

  it("never shows the browser's raw text", () => {
    const text = errorText(new TypeError("Failed to fetch"));
    expect(text).not.toContain("Failed to fetch");
    expect(text.length).toBeGreaterThan(0);
    // other errors keep their own text
    expect(errorText(new ApiError(null, {}, "no such group"))).toBe("no such group");
  });

  it("makes a read wait for the daemon and ask again", async () => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValue(ok([{ id: 1, name: "quattro" }]));
    vi.stubGlobal("fetch", fetch);
    const groups = await new Api("http://127.0.0.1:1", "t").groups();
    expect(groups).toEqual([{ id: 1, name: "quattro" }]);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("does not send a change again, and says so in the app's language", async () => {
    const fetch = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetch);
    const sent = new Api("http://127.0.0.1:1", "t").post(1, "hello");
    await expect(sent).rejects.toMatchObject({ code: "daemon_unreachable" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("a daemon that stays gone", () => {
  it("is started again by the shell after a while, then not more often than every few seconds", () => {
    const lost = 1_000_000;
    // connected, or just lost (a handover's new daemon is about to answer): leave it
    expect(shouldRevive(null, null, lost)).toBe(false);
    expect(shouldRevive(lost, null, lost + REVIVE_AFTER_MS - 1)).toBe(false);
    // gone for a while: start it
    expect(shouldRevive(lost, null, lost + REVIVE_AFTER_MS)).toBe(true);
    // asked just now: wait before asking again
    const asked = lost + REVIVE_AFTER_MS;
    expect(shouldRevive(lost, asked, asked + REVIVE_EVERY_MS - 1)).toBe(false);
    expect(shouldRevive(lost, asked, asked + REVIVE_EVERY_MS)).toBe(true);
  });
});

describe("opening a conversation on a paired computer", () => {
  it.each(["combined", "legacy", "downgraded"])("relates all rows to the same group with %s reads", async (mode) => {
    const detail = { group: { id: 3 }, members: [{ group_id: 3 }], cards: [] };
    const messages = [{ id: 17, group_id: 3 }];
    const asks = [{ id: 12, group_id: 3 }];
    const fetch = vi.fn(async (url: string) => {
      if (url.includes("/messages?")) return ok(messages);
      if (url.endsWith("/asks")) return ok(asks);
      return ok(mode === "combined" ? { ...detail, messages, asks } : detail);
    });
    vi.stubGlobal("fetch", fetch);
    const key = remoteKey(2, 3);
    const data = await new Api("http://127.0.0.1:1", "t").conversation(key, mode !== "legacy");
    expect(data.group).toMatchObject({ id: key, host: 2 });
    expect(data.messages).toEqual([{ id: 17, group_id: key }]);
    expect(data.asks).toEqual([{ id: 12, group_id: key }]);
    expect(data.members).toEqual([{ group_id: key }]);
    expect(fetch).toHaveBeenCalledTimes(mode === "combined" ? 1 : 3);
    expect(fetch.mock.calls[0][0]).toBe(
      "http://127.0.0.1:1/api/r/2/groups/3" +
        (mode === "legacy" ? "?light=true" : "?conversation=true&asides=true&light=true"),
    );
  });
});

describe("message search query params", () => {
  it("passes q, sender, before, and limit to GET /groups/{g}/messages", async () => {
    const fetch = vi.fn().mockResolvedValue(ok([]));
    vi.stubGlobal("fetch", fetch);
    await new Api("http://127.0.0.1:1", "t").messages(4, {
      q: "原图", // i18n-ignore: CJK search query fixture
      sender: "kai",
      before: 99,
      limit: 500,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const url = new URL(fetch.mock.calls[0][0] as string);
    expect(url.pathname).toBe("/api/groups/4/messages");
    expect(url.searchParams.get("q")).toBe("原图"); // i18n-ignore: CJK search query fixture
    expect(url.searchParams.get("sender")).toBe("kai");
    expect(url.searchParams.get("before")).toBe("99");
    expect(url.searchParams.get("limit")).toBe("500");
  });
});

describe("chat keys on a paired computer", () => {
  it("keeps the computer when resolving another chat in the same project", () => {
    expect(groupRef(sibling(remoteKey(8, 31), 42))).toEqual({ host: 8, id: 42 });
    expect(sibling(31, 42)).toBe(42);
  });

  it("maps nested group references without changing message or card IDs or the source", () => {
    const original = { rows: [{ id: 9, group_id: 3, waiting_on: [2, 4] }] };
    expect(relabel(original, 8)).toEqual({ rows: [{ id: 9, group_id: remoteKey(8, 3), waiting_on: [2, 4] }] });
    expect(original.rows[0].group_id).toBe(3);
  });
});

describe("which chats of a paired computer's project share files", () => {
  it("names them by the app's own keys", () => {
    const g = remoteGroup({ id: 1, shares: [{ threads: [1, 4], files: 3 }] } as Group, 2);
    expect(g.shares).toEqual([{ threads: [remoteKey(2, 1), remoteKey(2, 4)], files: 3 }]);
    expect(g.shares?.[0].threads[0]).toBe(g.id);
  });
});

describe("what a paired computer's thread waits for", () => {
  const work = { after: [4, 5], waiting_on: [4] } as ThreadWork;
  const keyed = { after: [remoteKey(2, 4), remoteKey(2, 5)], waiting_on: [remoteKey(2, 4)] };

  it("is named by the app's own keys, in the list and when it changes", () => {
    expect(remoteGroup({ id: 1, work } as Group, 2).work).toEqual(keyed);
    expect(remoteEvent({ kind: "work", group_id: 1, work }, 2)).toEqual({
      kind: "work",
      group_id: remoteKey(2, 1),
      work: keyed,
    });
  });
});

describe("changing a thread on a paired computer", () => {
  it("maps paired-host replies for closeThread, updateGroup, moveMessage, and updateWork", async () => {
    const host = 2;
    const key = remoteKey(host, 3);
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/closed")) {
        return ok({ id: 3, project: 1, work: { after: [4], waiting_on: [4] } });
      }
      if (url.endsWith("/work")) {
        expect(JSON.parse(init?.body as string)).toEqual({ after: [4, 5] });
        return ok({ after: [4, 5], waiting_on: [4] });
      }
      if (url.endsWith("/messages/19/move")) {
        return ok({
          group: { id: 7, project: 1, origin: { thread: 3, message: 19 } },
          message: { id: 19, group_id: 3 },
        });
      }
      return ok({ id: 3, project: 1, title: "Renamed" });
    });
    vi.stubGlobal("fetch", fetch);
    const api = new Api("http://127.0.0.1:1", "t");

    const closed = await api.closeThread(key, true);
    expect(closed).toMatchObject({
      id: key,
      host,
      project: remoteKey(host, 1),
      work: { after: [remoteKey(host, 4)], waiting_on: [remoteKey(host, 4)] },
    });

    const updated = await api.updateGroup(key, { title: "Renamed" });
    expect(updated).toMatchObject({ id: key, host, project: remoteKey(host, 1), title: "Renamed" });

    const moved = await api.moveMessage(key, 19, { title: "New thread" });
    expect(moved.group).toMatchObject({
      id: remoteKey(host, 7),
      host,
      project: remoteKey(host, 1),
      origin: { thread: key, message: 19 },
    });
    expect(moved.message).toMatchObject({ id: 19, group_id: key });

    const nextWork = await api.updateWork(key, { after: [4, 5] });
    expect(nextWork).toEqual({ after: [remoteKey(host, 4), remoteKey(host, 5)], waiting_on: [remoteKey(host, 4)] });
  });
});
