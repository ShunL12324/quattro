// @vitest-environment node
// End-to-end data layer tests against the real fake core (`@quattro/contract/fake`):
// row merging, per-row subscriptions, pending row replacement by `key`, resending after `drop()`,
// per-post `post_since` tracking, `reset`, and `Refused` error + retry.
import { serve } from "@quattro/contract/fake";
import { afterEach, expect, test } from "vitest";

import { Connection, RefusedError } from "./connection.ts";
import { Store } from "./store.ts";

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanup.length) {
    const fn = cleanup.pop()!;
    await fn();
  }
});

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("timed out waiting for condition");
}

test("merges rows and isolates per-row subscriptions", async () => {
  const core = await serve({ fixture: "post", pace: 20 });
  cleanup.push(() => core.close());

  const store = new Store();
  const conn = new Connection(store, {
    resolveTarget: async () => ({ url: core.url, token: core.token }),
    reconnectMs: 30,
  });
  cleanup.push(() => conn.stop());

  conn.watchPost(1);
  conn.start();

  await waitFor(() => store.getProjectIds().length === 1 && store.getPostCommentIds(1).length >= 10);
  expect(store.getProject(1)?.name).toBe("Quattro");
  expect(store.getProjectPostIds(1).doing.length).toBeGreaterThan(0);
  expect(store.getProjectPostIds(1).done.length).toBeGreaterThan(0);

  // Subscribing to comment #1 must NOT fire when a new comment is appended to post #1.
  let c1Calls = 0;
  let c2Calls = 0;
  const unsub1 = store.subscribeRow("comment", 1, () => c1Calls++);
  const unsub2 = store.subscribeRow("comment", 2, () => c2Calls++);
  cleanup.push(unsub1, unsub2);

  await conn.say(1, 2, "isolated update check");
  await waitFor(() => [...store.comment.values()].some((c) => c.body === "isolated update check"));

  expect(c1Calls).toBe(0);
  expect(c2Calls).toBe(0);
});

test("pending post and comment are shown immediately and replaced by key when core responds", async () => {
  const core = await serve({ fixture: "home", pace: 15 });
  cleanup.push(() => core.close());

  const store = new Store();
  const conn = new Connection(store, {
    resolveTarget: async () => ({ url: core.url, token: core.token }),
    reconnectMs: 30,
  });
  cleanup.push(() => conn.stop());

  conn.start();
  await waitFor(() => store.getConnection().state === "live" && store.getProjectIds().length === 1);

  const postPromise = conn.createPost(1, "测试新帖子\n详细说明");
  // Pending post is immediately visible before the HTTP response finishes.
  const pendingBefore = store.getPendingPosts(1);
  expect(pendingBefore).toHaveLength(1);
  const postKey = pendingBefore[0].key;

  const did = await postPromise;
  expect(did).not.toBeNull();

  // Wait for the real post with the same key to replace the pending post, then for moderator to solve it.
  await waitFor(() => store.getPost(did!.id)?.key === postKey && store.getPendingPosts(1).length === 0);
  expect(store.getPost(did!.id)?.title).toBe("测试新帖子");

  conn.watchPost(did!.id);
  await waitFor(() => store.getPost(did!.id)?.state === "done");
  expect(store.getPostCommentIds(did!.id).length).toBeGreaterThanOrEqual(1);

  // Reply to the solved post: pending comment appears immediately, then gets replaced by key and reopens post.
  const sayPromise = conn.say(did!.id, null, "再追问一句");
  const pendingComments = store.getPendingComments(did!.id);
  expect(pendingComments).toHaveLength(1);
  const commentKey = pendingComments[0].key;

  const said = await sayPromise;
  expect(said).not.toBeNull();
  await waitFor(() => store.getComment(said!.id)?.key === commentKey && store.getPendingComments(did!.id).length === 0);
});

test("resends unsent request with the same key after drop() without duplicating", async () => {
  const core = await serve({ fixture: "post", pace: 20 });
  cleanup.push(() => core.close());

  let blockHttp = true;
  const realFetch = globalThis.fetch.bind(globalThis);
  const store = new Store();
  const conn = new Connection(store, {
    resolveTarget: async () => ({ url: core.url, token: core.token }),
    reconnectMs: 40,
    noticeDelayMs: 50,
    fetch: (input, init) => {
      if (blockHttp) return Promise.reject(new TypeError("simulated disconnect"));
      return realFetch(input, init);
    },
  });
  cleanup.push(() => conn.stop());

  conn.watchPost(1);
  conn.start();
  await waitFor(() => store.getConnection().state === "live" && store.getPostCommentIds(1).length >= 10);

  // Simulate connection drop while sending: request stays pending with its key.
  const sendPromise = conn.say(1, null, "sent across drop");
  expect(store.getPendingComments(1)).toHaveLength(1);
  const key = store.getPendingComments(1)[0].key;

  core.drop();
  await waitFor(() => store.getConnection().state === "reconnecting");

  // Core comes back: reconnect flushes outbox with the exact same key.
  blockHttp = false;
  const did = await sendPromise;
  expect(did).not.toBeNull();
  await waitFor(() => store.getPendingComments(1).length === 0);

  const matches = [...store.comment.values()].filter((c) => c.key === key);
  expect(matches).toHaveLength(1);
  expect(matches[0].body).toBe("sent across drop");
});

test("tracks post_since per post and clears all rows + post_since on reset", async () => {
  const coreA = await serve({ fixture: "post", pace: 20 });
  cleanup.push(() => coreA.close());

  let activeTarget = { url: coreA.url, token: coreA.token };
  const store = new Store();
  const conn = new Connection(store, {
    resolveTarget: async () => activeTarget,
    reconnectMs: 30,
  });
  cleanup.push(() => conn.stop());

  conn.watchPost(1);
  conn.start();
  await waitFor(() => store.getPostCommentIds(1).length >= 10);
  const post1Rev = conn.getPostSince(1);
  expect(post1Rev).toBeGreaterThan(0);

  // Switching to post 2 preserves post 1's post_since and records post 2's post_since.
  conn.watchPost(2);
  await waitFor(() => conn.getPostSince(2) > 0);
  expect(conn.getPostSince(1)).toBe(post1Rev);

  // Start a fresh core with a different fixture/db (`empty` has db "empty" vs "fixture") and drop coreA.
  const coreB = await serve({ fixture: "empty", pace: 20 });
  cleanup.push(() => coreB.close());

  activeTarget = { url: coreB.url, token: coreB.token };
  coreA.drop();

  // On reconnect to coreB, `reset: true` clears every row from coreA and resets per-post `post_since`.
  await waitFor(() => store.getProjectIds().length === 0 && store.getPostCommentIds(1).length === 0);
  expect(conn.getPostSince(1)).toBe(0);
  expect(store.project.size).toBe(0);
  expect(store.post.size).toBe(0);
  expect(store.comment.size).toBe(0);
  expect(store.session.size).toBe(0);
});

test("marks refused requests with error code and supports retry and dismiss", async () => {
  const core = await serve({ fixture: "empty", pace: 20 });
  cleanup.push(() => core.close());

  const store = new Store();
  const conn = new Connection(store, {
    resolveTarget: async () => ({ url: core.url, token: core.token }),
    reconnectMs: 30,
  });
  cleanup.push(() => conn.stop());

  conn.start();
  await waitFor(() => store.getConnection().state === "live");

  // Sending a comment to non-existent post 99 returns 404 not_found.
  const result = await conn.say(99, null, "hello?");
  expect(result).toBeNull();

  const pending = store.getPendingComments(99);
  expect(pending).toHaveLength(1);
  expect(pending[0].error?.code).toBe("not_found");

  // Dismiss removes the failed pending comment cleanly.
  conn.dismissFailed(pending[0].key);
  expect(store.getPendingComments(99)).toHaveLength(0);

  // Refused project creation rejects with RefusedError and does not stay queued.
  await expect(conn.createProject("   ")).rejects.toMatchObject({ name: "RefusedError", code: "invalid" });
  expect(new RefusedError("invalid", "empty").code).toBe("invalid");
});

test("clears stale now lines on reconnect and when a session stops working", async () => {
  const core = await serve({ fixture: "post", pace: 20 });
  cleanup.push(() => core.close());

  const store = new Store();
  const conn = new Connection(store, {
    resolveTarget: async () => ({ url: core.url, token: core.token }),
    reconnectMs: 30,
  });
  cleanup.push(() => conn.stop());

  conn.watchPost(1);
  conn.start();
  await waitFor(() => store.getPostSessionIds(1).length > 0);

  // Simulate an active `now` line, then a session leaving `working` clears it immediately.
  store.applyNow({ session: 2, text: "正在写回复" });
  expect(store.getNow(2)).toBe("正在写回复");
  const s2 = store.getSession(2)!;
  store.applySync({
    db: "fixture",
    rev: 999,
    reset: false,
    post: 1,
    rows: {
      project: [],
      member: [],
      post: [],
      comment: [],
      work: [],
      question: [],
      session: [{ ...s2, state: "resting" }],
    },
  });
  expect(store.getNow(2)).toBeNull();

  // Simulate a `now` line on another session, then drop() reconnects and clears stale `now` lines.
  store.applyNow({ session: 3, text: "正在跑测试" });
  expect(store.getNow(3)).toBe("正在跑测试");
  core.drop();
  await waitFor(() => store.getConnection().state === "reconnecting");
  await waitFor(() => store.getConnection().state === "live");
  expect(store.getNow(3)).toBeNull();
});

test("groups 600 comments by parent in one pass for O(1) child lookups", () => {
  const store = new Store();
  const comments = Array.from({ length: 600 }, (_, i) => ({
    id: i + 1,
    rev: i + 1,
    key: `k-${i + 1}`,
    post: 1,
    parent: i === 0 ? null : Math.floor((i - 1) / 3) + 1,
    author: 1,
    body: `comment ${i + 1}`,
    created_at: 1798000000000 + i * 1000,
  }));
  store.applySync({
    db: "bench",
    rev: 600,
    reset: true,
    post: 1,
    rows: { project: [], member: [], post: [], comment: comments, work: [], question: [], session: [] },
  });

  expect(store.getChildCommentIds(1, null)).toEqual([1]);
  expect(store.getChildCommentIds(1, 1)).toEqual([2, 3, 4]);
  expect(store.getChildCommentIds(1, 2)).toEqual([5, 6, 7]);
  // Stable reference on repeated reads
  expect(store.getChildCommentIds(1, 1)).toBe(store.getChildCommentIds(1, 1));
});

test("persists unsent outbox across app restart and sends once with original key", async () => {
  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  };

  // Window 1: core is unreachable; boss sends a comment, then window closes immediately.
  const store1 = new Store();
  const conn1 = new Connection(store1, {
    resolveTarget: () => Promise.reject(new Error("core stopped")),
    reconnectMs: 5000,
    storage,
    storageKey: "test-outbox",
  });
  conn1.start();
  void conn1.say(1, null, "sent while core was stopped");
  const pending1 = store1.getPendingComments(1);
  expect(pending1).toHaveLength(1);
  const originalKey = pending1[0].key;
  expect(mem.has("test-outbox")).toBe(true);
  conn1.stop();

  // Window 2: core comes back; new Store + Connection hydrate outbox and send once with the same key.
  const core = await serve({ fixture: "post", pace: 20 });
  cleanup.push(() => core.close());

  const store2 = new Store();
  const conn2 = new Connection(store2, {
    resolveTarget: async () => ({ url: core.url, token: core.token }),
    reconnectMs: 30,
    storage,
    storageKey: "test-outbox",
  });
  cleanup.push(() => conn2.stop());
  conn2.watchPost(1);
  conn2.start();

  // Pending row is visible right away before sync lands.
  expect(store2.getPendingComments(1)).toHaveLength(1);
  expect(store2.getPendingComments(1)[0].key).toBe(originalKey);

  // Once connected, it sends with originalKey, lands exactly once, and clears persisted outbox.
  await waitFor(() => store2.getPendingComments(1).length === 0 && !mem.has("test-outbox"));
  const matching = [...store2.comment.values()].filter((c) => c.key === originalKey);
  expect(matching).toHaveLength(1);
  expect(matching[0].body).toBe("sent while core was stopped");
});

test("fake core /health requires token and returns 200 empty body", async () => {
  const core = await serve({ fixture: "empty" });
  cleanup.push(() => core.close());

  const noAuth = await fetch(`${core.url}/health`);
  expect(noAuth.status).toBe(401);

  const ok = await fetch(`${core.url}/health`, { headers: { authorization: `Bearer ${core.token}` } });
  expect(ok.status).toBe(200);
  expect(await ok.text()).toBe("");
});

test("work row updates wake only that row's subscriber, and reset clears work table", () => {
  const store = new Store();
  const baseWork = (id: number, title: string) => ({
    id,
    rev: id,
    post: 1,
    title,
    owner: 2,
    helpers: [] as number[],
    after: [] as number[],
    state: "doing" as const,
    stopped: false,
    result: null,
    done_at: null,
    dropped: false,
    last: null,
    branch: null,
  });

  store.applySync({
    db: "d1",
    rev: 10,
    reset: true,
    post: 1,
    rows: {
      project: [],
      member: [],
      post: [],
      comment: [
        { id: 1, rev: 1, key: "k1", post: 1, parent: null, author: null, body: "boss line", created_at: 1000 },
        { id: 2, rev: 2, key: "k2", post: 1, parent: 1, author: 2, body: "member line", created_at: 2000 },
        { id: 3, rev: 3, key: "k3", post: 1, parent: 2, author: null, body: "boss follow-up", created_at: 3000 },
      ],
      work: [baseWork(10, "后台部分"), baseWork(11, "界面部分")],
      question: [],
      session: [],
    },
  });

  expect(store.getPostWorkIds(1)).toEqual([10, 11]);
  expect(store.getPostCommentIndex(1).bossCommentIds).toEqual([1, 3]);

  let w10Calls = 0;
  let w11Calls = 0;
  let listCalls = 0;
  const u1 = store.subscribeRow("work", 10, () => w10Calls++);
  const u2 = store.subscribeRow("work", 11, () => w11Calls++);
  const u3 = store.subscribeTable("works:1", () => listCalls++);
  cleanup.push(u1, u2, u3);

  // Updating work #10 wakes ONLY work #10 — not work #11 and not the post's work list.
  store.applySync({
    db: "d1",
    rev: 11,
    reset: false,
    post: 1,
    rows: {
      project: [],
      member: [],
      post: [],
      comment: [],
      work: [{ ...baseWork(10, "后台部分"), rev: 11, state: "review", result: "改好了" }],
      question: [],
      session: [],
    },
  });

  expect(w10Calls).toBe(1);
  expect(w11Calls).toBe(0);
  expect(listCalls).toBe(0);
  expect(store.getWork(10)?.state).toBe("review");

  // Adding a brand-new work #12 wakes the post's work list.
  store.applySync({
    db: "d1",
    rev: 12,
    reset: false,
    post: 1,
    rows: {
      project: [],
      member: [],
      post: [],
      comment: [],
      work: [baseWork(12, "一起验收")],
      question: [],
      session: [],
    },
  });
  expect(listCalls).toBe(1);
  expect(store.getPostWorkIds(1)).toEqual([10, 11, 12]);

  // Reset clears the work table and its cached post list.
  store.applySync({
    db: "d2",
    rev: 1,
    reset: true,
    post: 1,
    rows: { project: [], member: [], post: [], comment: [], work: [], question: [], session: [] },
  });
  expect(store.work.size).toBe(0);
  expect(store.getPostWorkIds(1)).toEqual([]);
  expect(store.getWork(10)).toBeUndefined();
});

test("drop() while members work keeps pieces on screen and reconnects quietly", async () => {
  const core = await serve({ fixture: "home", pace: 40 });
  cleanup.push(() => core.close());

  const store = new Store();
  const bootErrors: Array<string | null> = [];
  const unsub = store.subscribeStatus(() => bootErrors.push(store.getConnection().bootError));
  cleanup.push(unsub);

  const conn = new Connection(store, {
    resolveTarget: async () => ({ url: core.url, token: core.token }),
    reconnectMs: 25,
    noticeDelayMs: 500,
    storageKey: null,
  });
  cleanup.push(() => conn.stop());

  conn.start();
  await waitFor(() => store.getConnection().state === "live" && store.getProjectIds().length === 1);

  const did = await conn.createPost(1, "请帮我拆成几件事一起做");
  expect(did).not.toBeNull();
  conn.watchPost(did!.id);

  // Wait until pieces of work exist and members are actively working.
  await waitFor(() => store.getPostWorkIds(did!.id).length === 3);
  const workIdsBefore = [...store.getPostWorkIds(did!.id)];

  core.drop();
  await waitFor(() => store.getConnection().state === "reconnecting");

  // While reconnecting: pieces and post stay on screen, no bootError banner.
  expect(store.getPost(did!.id)).toBeDefined();
  expect(store.getPostWorkIds(did!.id)).toEqual(workIdsBefore);
  expect(store.getConnection().bootError).toBeNull();

  // Reconnects cleanly and pieces finish without dropping off screen.
  await waitFor(() => store.getConnection().state === "live");
  await waitFor(() => store.getPost(did!.id)?.state === "done", 6000);
  expect(store.getPostWorkIds(did!.id)).toEqual(workIdsBefore);
  expect(bootErrors.every((e) => e === null)).toBe(true);
});

test("core replacement with another token while working keeps rows, avoids bootError, and delivers in-flight say", async () => {
  const coreV1 = await serve({ fixture: "home", token: "tok-v1", pace: 40 });
  cleanup.push(() => coreV1.close());
  const coreV2 = await serve({ fixture: "home", token: "tok-v2", pace: 40 });
  cleanup.push(() => coreV2.close());

  let activeCore = coreV1;
  let transientFailures = 0;
  let reconnectingShown = 0;
  const bootErrors: Array<string | null> = [];

  const store = new Store();
  const unsub = store.subscribeStatus(() => {
    const snap = store.getConnection();
    bootErrors.push(snap.bootError);
    if (snap.showReconnecting) reconnectingShown += 1;
  });
  cleanup.push(unsub);

  const conn = new Connection(store, {
    resolveTarget: async () => {
      if (transientFailures > 0) {
        transientFailures -= 1;
        throw new Error("core restarting during version swap");
      }
      return { url: activeCore.url, token: activeCore.token };
    },
    reconnectMs: 25,
    noticeDelayMs: 40,
    storageKey: null,
  });
  cleanup.push(() => conn.stop());

  conn.start();
  await waitFor(() => store.getConnection().state === "live" && store.getProjectIds().length === 1);

  const did = await conn.createPost(1, "拆一下这个功能");
  expect(did).not.toBeNull();
  conn.watchPost(did!.id);
  await waitFor(() => store.getPostWorkIds(did!.id).length === 3);

  // Swap from coreV1 to coreV2 (different port + token) with one transient ensure_core failure in between.
  transientFailures = 1;
  activeCore = coreV2;
  coreV1.drop();

  await waitFor(() => store.getConnection().state === "reconnecting");
  // Existing rows and pieces stay visible while the replacement core is coming up.
  expect(store.getPostWorkIds(did!.id).length).toBe(3);

  // Reconnects to coreV2 cleanly; notice clears and no bootError was ever shown.
  await waitFor(() => store.getConnection().state === "live" && !store.getConnection().showReconnecting, 5000);
  expect(bootErrors.every((e) => e === null)).toBe(true);
  expect(reconnectingShown).toBeLessThanOrEqual(2);

  // If a write hits a stale token (401) right across a swap, it resends with the same key once connected.
  const coreV3 = await serve({ fixture: "post", token: "tok-v3", pace: 20 });
  cleanup.push(() => coreV3.close());
  activeCore = coreV3;
  // Trigger a write against a mismatched token by swapping coreV2's target via a 401-returning fetch wrapper.
  const store2 = new Store();
  let useV3 = false;
  let rejected401 = false;
  const realFetch = globalThis.fetch.bind(globalThis);
  const conn2 = new Connection(store2, {
    resolveTarget: async () => ({
      url: useV3 ? coreV3.url : coreV2.url,
      token: useV3 ? coreV3.token : coreV2.token,
    }),
    reconnectMs: 25,
    storageKey: null,
    fetch: (input, init) => {
      if (!rejected401 && String(input).endsWith("/do")) {
        rejected401 = true;
        useV3 = true;
        return Promise.resolve(
          new Response(JSON.stringify({ code: "unknown", message: "stale token" }), {
            status: 401,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return realFetch(input, init);
    },
  });
  cleanup.push(() => conn2.stop());

  conn2.watchPost(1);
  conn2.start();
  await waitFor(() => store2.getConnection().state === "live");

  const sayPromise = conn2.say(1, null, "sent across token swap");
  const key = store2.getPendingComments(1)[0].key;
  const said = await sayPromise;
  expect(said).not.toBeNull();
  await waitFor(() => store2.getPendingComments(1).length === 0);
  expect([...store2.comment.values()].filter((c) => c.key === key)).toHaveLength(1);
});

test("exposes bootError on second consecutive resolveTarget failure after sync while keeping rows, then clears on recovery", async () => {
  const core = await serve({ fixture: "home", pace: 40 });
  cleanup.push(() => core.close());

  let failCount = 0;
  let attemptsAfterDrop = 0;
  let dropStarted = false;
  const seenStates: Array<{ state: string; bootError: string | null }> = [];

  const store = new Store();
  const unsub = store.subscribeStatus(() => {
    const snap = store.getConnection();
    seenStates.push({ state: snap.state, bootError: snap.bootError });
  });
  cleanup.push(unsub);

  const conn = new Connection(store, {
    resolveTarget: async () => {
      if (dropStarted) {
        attemptsAfterDrop += 1;
        if (attemptsAfterDrop <= failCount) {
          throw new Error(`core failed to start (#${attemptsAfterDrop})`);
        }
      }
      return { url: core.url, token: core.token };
    },
    reconnectMs: 25,
    noticeDelayMs: 500,
    storageKey: null,
  });
  cleanup.push(() => conn.stop());

  conn.start();
  await waitFor(() => store.getConnection().state === "live" && store.getProjectIds().length === 1);

  const did = await conn.createPost(1, "拆成几件事来测换版本失败");
  expect(did).not.toBeNull();
  conn.watchPost(did!.id);
  await waitFor(() => store.getPostWorkIds(did!.id).length === 3);

  // Fail twice in a row after drop, then allow recovery on attempt 3.
  failCount = 2;
  dropStarted = true;
  core.drop();

  // First failure stays quiet; second failure exposes bootError while keeping rows and pieces on screen.
  await waitFor(() => store.getConnection().bootError !== null);
  expect(store.getConnection().state).toBe("offline");
  expect(store.getConnection().bootError).toContain("#2");
  expect(store.getPost(did!.id)).toBeDefined();
  expect(store.getPostWorkIds(did!.id)).toHaveLength(3);
  expect(seenStates.some((s) => s.state === "reconnecting" && s.bootError === null)).toBe(true);

  // Once the core recovers on attempt 3, bootError clears and state returns to live.
  await waitFor(() => store.getConnection().state === "live" && store.getConnection().bootError === null);
  expect(store.getPostWorkIds(did!.id)).toHaveLength(3);
});

test("step 3 actions: split, join, answer, stop/resume, seen, find, members, engines, uploadFile, and indexes", async () => {
  const core = await serve({ fixture: "post", pace: 20 });
  cleanup.push(() => core.close());

  const store = new Store();
  const conn = new Connection(store, {
    resolveTarget: async () => ({ url: core.url, token: core.token }),
    reconnectMs: 25,
    storageKey: null,
  });
  cleanup.push(() => conn.stop());

  conn.watchPost(1);
  conn.start();
  await waitFor(() => store.getConnection().state === "live" && store.getPostCommentIds(1).length >= 5);

  // Project post groups & rail waiting count (asking + halted only, not doing).
  const groups = store.getProjectPostGroups(1);
  expect(groups.asking.length).toBeGreaterThan(0);
  expect(store.getProjectWaitingCount(1)).toBe(groups.asking.length);
  const titlesBefore = store.getProjectPostTitles(1);
  expect(titlesBefore.get(112)).toBe(store.getPost(1)?.title);

  // Updating another post's activity/state without changing its number or title keeps postTitles stable.
  let titleNotified = 0;
  const unsubTitles = store.subscribeTable("postTitles:1", () => titleNotified++);
  cleanup.push(unsubTitles);
  const post1 = store.getPost(1)!;
  store.applySync({
    db: "fixture",
    rev: post1.rev + 1000,
    reset: false,
    post: null,
    rows: {
      project: [],
      member: [],
      post: [{ ...post1, rev: post1.rev + 1000, active_at: post1.active_at + 1000, news: !post1.news }],
      comment: [],
      work: [],
      question: [],
      session: [],
    },
  });
  expect(titleNotified).toBe(0);
  expect(store.getProjectPostTitles(1)).toBe(titlesBefore);

  // Working posts map is cached and returns the same reference until working changes.
  const workingA = store.getWorkingPosts(1);
  const workingB = store.getWorkingPosts(1);
  expect(workingA).toBe(workingB);

  // CommentIndex.latestMemberAtByRoot tracks non-boss latest timestamp per top-level subtree.
  const idx = store.getPostCommentIndex(1);
  expect(idx.latestMemberAtByRoot.size).toBeGreaterThan(0);

  // Find returns hits + more flag for #112 and keywords, supports section filter, empty for blank query.
  const byNumber = await conn.find(1, "#112");
  expect(byNumber.hits.some((h) => h.post === 1)).toBe(true);
  expect(byNumber.more).toBe(false);
  const bySection = await conn.find(1, "#112", undefined, "Issue");
  expect(bySection.hits).toEqual([]);
  expect(await conn.find(1, "   ")).toEqual({ hits: [], more: false, near: false });

  // Engines endpoint returns list of engines.
  const engines = await conn.getEngines();
  expect(engines.some((e) => e.engine === "claude")).toBe(true);

  // Split off from a comment with an empty body; split indexes update reactively.
  let splitNotified = 0;
  const unsubSplit = store.subscribeTable("splits:comment:1", () => splitNotified++);
  cleanup.push(unsubSplit);

  const splitDid = await conn.split(1, "", { post: 1, comment: 1 });
  await waitFor(() => store.getSplitsFromComment(1).includes(splitDid.id));
  expect(store.getSplitsFromPost(1)).toContain(splitDid.id);
  expect(splitNotified).toBeGreaterThanOrEqual(1);

  // Stop & resume on the split post.
  await conn.stopPost(splitDid.id);
  await waitFor(() => store.getPost(splitDid.id)?.state === "halted");
  await conn.resume(splitDid.id);
  await waitFor(() => store.getPost(splitDid.id)?.state !== "halted");

  // Join the newly split post into post #1.
  await conn.join(splitDid.id, 1);
  await waitFor(() => store.getPost(splitDid.id)?.joined === 1);
  expect(store.getJoinedIntoPost(1)).toContain(splitDid.id);

  // Answer open question on post #1, then answering a second time rejects with RefusedError("conflict").
  const openQ = store.getPostQuestions(1).find((q) => q.state === "open");
  expect(openQ).toBeDefined();
  await conn.answer(openQ!.id, 0, null);
  await waitFor(() => store.getQuestion(openQ!.id)?.state === "answered");
  await expect(conn.answer(openQ!.id, 0, null)).rejects.toMatchObject({ name: "RefusedError", code: "conflict" });

  // Seen clears news.
  await conn.seen(1);
  await waitFor(() => store.getPost(1)?.news === false);

  // Standing member CRUD: create, duplicate refusal (throws RefusedError), edit, leave.
  const added = await conn.saveMember({
    project: 1,
    member: null,
    name: "zephyr",
    role: "测试成员",
    engine: "claude",
    model: null,
  });
  await waitFor(() => store.getMember(added.id)?.name === "zephyr");
  await expect(
    conn.saveMember({
      project: 1,
      member: null,
      name: "zephyr",
      role: "重复",
      engine: "claude",
      model: null,
    }),
  ).rejects.toMatchObject({ name: "RefusedError", code: "conflict" });

  await conn.saveMember({
    project: 1,
    member: added.id,
    name: "zephyr",
    role: "更新后的职责",
    engine: "claude",
    model: "sonnet",
  });
  await waitFor(() => store.getMember(added.id)?.role === "更新后的职责");

  await conn.leaveMember(added.id);
  await waitFor(() => store.getMember(added.id)?.left === true);

  // Upload file and read bytes back via getFileUrl.
  const blob = new Blob(["hello file bytes"], { type: "text/plain" });
  const uploaded = await conn.uploadFile(blob, "notes.txt");
  expect(uploaded.id).toBeGreaterThan(0);
  expect(uploaded.name).toBe("notes.txt");
  expect(uploaded.size).toBe(16);

  const fileUrl = conn.getFileUrl(uploaded.id);
  expect(fileUrl).not.toBeNull();
  const downloaded = await fetch(fileUrl!);
  expect(downloaded.status).toBe(200);
  expect(await downloaded.text()).toBe("hello file bytes");

  // Rejects files > 100 MB before sending.
  const tooBig = { size: 100 * 1024 * 1024 + 1 } as Blob;
  await expect(conn.uploadFile(tooBig, "huge.bin")).rejects.toMatchObject({ name: "RefusedError", code: "invalid" });
});

test("moveProject updates path, name, and missing on the same project id, and surfaces refusal message", async () => {
  const core = await serve({ fixture: "missing", pace: 20 });
  cleanup.push(() => core.close());

  const store = new Store();
  const conn = new Connection(store, {
    resolveTarget: async () => ({ url: core.url, token: core.token }),
    reconnectMs: 25,
    storageKey: null,
  });
  cleanup.push(() => conn.stop());

  conn.start();
  await waitFor(() => store.getConnection().state === "live" && store.getProjectIds().length === 1);

  const other = await conn.createProject("/work/other-repo");
  await waitFor(() => store.getProject(other.id)?.path === "/work/other-repo");

  // Refused when another project already uses the folder, preserving the core's message.
  await expect(conn.moveProject(1, "/work/other-repo")).rejects.toMatchObject({
    name: "RefusedError",
    code: "conflict",
    message: "another project already uses this folder",
  });

  // Moving project 1 keeps id 1 and updates path, name, and missing.
  const moved = await conn.moveProject(1, "/work/quattro-renamed");
  expect(moved.id).toBe(1);
  await waitFor(
    () =>
      store.getProject(1)?.path === "/work/quattro-renamed" &&
      store.getProject(1)?.name === "quattro-renamed" &&
      store.getProject(1)?.missing === false,
  );
});

test("removeProject refuses with conflict while members work, removes on stop=true, and restores on re-add", async () => {
  const core = await serve({ fixture: "post", pace: 20 });
  cleanup.push(() => core.close());

  const store = new Store();
  const conn = new Connection(store, {
    resolveTarget: async () => ({ url: core.url, token: core.token }),
    reconnectMs: 25,
    storageKey: null,
  });
  cleanup.push(() => conn.stop());

  conn.start();
  await waitFor(() => store.getConnection().state === "live" && store.getProjectIds().length === 1);
  const project = store.getProject(1)!;
  const postCount = store.post.size;
  expect(postCount).toBeGreaterThan(0);

  await expect(conn.removeProject(1, false)).rejects.toMatchObject({
    name: "RefusedError",
    code: "conflict",
    message: expect.stringMatching(/^\d+ members working or queued$/),
  });
  expect(store.getProjectIds()).toEqual([1]);

  const removed = await conn.removeProject(1, true);
  expect(removed.id).toBe(1);
  await waitFor(() => store.getProjectIds().length === 0 && store.post.size === 0);

  const restored = await conn.createProject(project.path);
  expect(restored.id).toBe(1);
  await waitFor(() => store.getProjectIds().includes(1) && store.post.size === postCount);
});

test("the boss's phone is connected step by step, and a refusal says why", async () => {
  const core = await serve({ fixture: "post", pace: 5 });
  cleanup.push(() => core.close());
  const store = new Store();
  const conn = new Connection(store, { resolveTarget: async () => ({ url: core.url, token: core.token }) });
  cleanup.push(() => conn.stop());
  conn.start();
  await waitFor(() => store.getConnection().state === "live");

  await expect(conn.setWeChat({ do: "on", lang: "zh" })).rejects.toBeInstanceOf(RefusedError);
  let phone = await conn.setWeChat({ do: "connect", lang: "zh" });
  expect(phone.state).toBe("starting");
  let qr: string | null = null;
  while (phone.state !== "code") {
    phone = (await conn.getWeChat())!;
    qr ??= phone.qr;
  }
  expect(qr).toContain("<svg");
  expect(await conn.setWeChat({ do: "code", code: "77" })).toMatchObject({ state: "on", qr: null, error: null });
  expect((await conn.setWeChat({ do: "disconnect" })).state).toBe("none");
});

test("clears stale now lines when leaving or switching the watched post", async () => {
  const core = await serve({ fixture: "post", pace: 20 });
  cleanup.push(() => core.close());

  const store = new Store();
  const conn = new Connection(store, {
    resolveTarget: async () => ({ url: core.url, token: core.token }),
    reconnectMs: 30,
    storageKey: null,
  });
  cleanup.push(() => conn.stop());

  conn.watchPost(1);
  conn.start();
  await waitFor(() => store.getPostSessionIds(1).length > 0);

  store.applyNow({ session: 2, text: "正在写回复" });
  expect(store.getNow(2)).toBe("正在写回复");

  // Leaving the post clears ephemeral `now` lines so they never linger across posts.
  conn.watchPost(null);
  expect(store.getNow(2)).toBeNull();
});

test("evicts oldest closed posts beyond maxCachedPosts and refetches them when reopened", async () => {
  const core = await serve({ fixture: "many", pace: 20 });
  cleanup.push(() => core.close());

  const store = new Store();
  const conn = new Connection(store, {
    resolveTarget: async () => ({ url: core.url, token: core.token }),
    reconnectMs: 30,
    storageKey: null,
    maxCachedPosts: 2,
  });
  cleanup.push(() => conn.stop());

  conn.start();
  await waitFor(() => store.getConnection().state === "live" && store.post.size > 10);

  const ids = [...store.post.values()]
    .filter((p) => p.id >= 1000)
    .slice(0, 4)
    .map((p) => p.id);
  expect(ids).toHaveLength(4);

  for (const id of ids.slice(0, 3)) {
    conn.watchPost(id);
    await waitFor(() => conn.getPostSince(id) > 0 && store.getPostCommentIds(id).length > 0);
  }

  // With maxCachedPosts=2, opening the 3rd post evicts the 1st post's detail rows and post_since.
  expect(conn.getPostSince(ids[0])).toBe(0);
  expect(store.getPostCommentIds(ids[0])).toHaveLength(0);
  expect(conn.getPostSince(ids[1])).toBeGreaterThan(0);
  expect(conn.getPostSince(ids[2])).toBeGreaterThan(0);

  // Reopening the evicted 1st post fetches its comments cleanly with post_since=0.
  conn.watchPost(ids[0]);
  await waitFor(() => conn.getPostSince(ids[0]) > 0 && store.getPostCommentIds(ids[0]).length > 0);
  expect(conn.getPostSince(ids[1])).toBe(0);
  expect(store.getPostCommentIds(ids[1])).toHaveLength(0);
});
