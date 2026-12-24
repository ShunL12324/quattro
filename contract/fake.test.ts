// @vitest-environment node
import { afterEach, expect, test } from "vitest";

import { type Did, type FindResult, type Push, type Request, type Sync } from "./contract.ts";
import { serve } from "./fake.mjs";

let core: Awaited<ReturnType<typeof serve>>;
afterEach(() => core.close());

const headers = () => ({ authorization: `Bearer ${core.token}` });
const read = async (query = "") =>
  (await (await fetch(`${core.url}/sync?${query}`, { headers: headers() })).json()) as Sync;
const send = (request: Request) =>
  fetch(`${core.url}/do`, { method: "POST", headers: headers(), body: JSON.stringify(request) });

test("reads everything once, then only what changed", async () => {
  core = await serve({ fixture: "post" });
  const all = await read("post=1");
  expect(all.reset).toBe(true);
  expect(all.rows.comment.length).toBeGreaterThan(5);
  const none = await read(`db=${all.db}&since=${all.rev}&post=1&post_since=${all.rev}`);
  expect(none.reset).toBe(false);
  expect(Object.values(none.rows).flat()).toEqual([]);
});

test("reconnecting a missing folder resumes the post that was waiting for it", async () => {
  core = await serve({ fixture: "missing", pace: 5 });
  const post = (await (await send({ key: "p", do: "post", project: 1, body: "hello", origin: null })).json()) as Did;
  const state = async () => (await read()).rows.post.find((p) => p.id === post.id)?.state;
  expect(await state()).toBe("halted");
  const request: Request = { key: "m", do: "move", project: 1, path: "/new/place" };
  expect(await (await send(request)).json()).toMatchObject({ id: 1 });
  expect((await read()).rows.project[0]).toMatchObject({ path: request.path, name: "place", missing: false });
  await expect.poll(state).toBe("done");
});

test("ticking a solved post clears its step in home and the opened post", async () => {
  core = await serve({ fixture: "home" });
  const before = await read();
  const post = before.rows.post.find((p) => p.todo !== null)!;
  expect(await (await send({ key: "tick", do: "ticked", post: post.id })).json()).toMatchObject({ id: post.id });
  const changed = await read(`db=${before.db}&since=${before.rev}`);
  expect(changed.rows.post).toEqual([{ ...post, todo: null, rev: changed.rev }]);
  expect((await read(`post=${post.id}`)).rows.post).toContainEqual(changed.rows.post[0]);
});

test("a repeated key does nothing", async () => {
  core = await serve({ fixture: "empty" });
  const project = (await (await send({ key: "a", do: "project", path: "C:/work/demo" })).json()) as Did;
  const asked: Request = { key: "b", do: "post", project: project.id, body: "能发多少字？", origin: null };
  const first = await (await send(asked)).json();
  expect(await (await send(asked)).json()).toEqual(first);
  expect((await read()).rows.post).toHaveLength(1);
});

test("a comment is answered and the post solved over /live", async () => {
  core = await serve({ fixture: "post", pace: 5 });
  const socket = new WebSocket(`${core.url.replace("http", "ws")}/live?token=${core.token}`);
  socket.onopen = () => socket.send(JSON.stringify({ db: null, since: 0, post: 1, post_since: 0 }));
  const lines: (string | null)[] = [];
  const said = await new Promise<string>((done) => {
    socket.onmessage = ({ data }) => {
      const push = JSON.parse(data) as Push;
      if ("now" in push) return void lines.push(push.now.text);
      // Speak only once the post is followed: the script starts then, however slow the machine.
      if (push.sync.reset) return void send({ key: "a", do: "say", post: 1, parent: null, body: "好了吗？" });
      if (push.sync.rows.post.some((p) => p.id === 1 && p.state === "done")) done(push.sync.rows.comment.at(-1)!.body);
    };
  });
  socket.close();
  expect(said).toContain("假后台");
  expect(lines).toEqual(["正在看帖子", "正在写回复", null]);
});

test("a post is done as pieces of work: two at once, the third after them", async () => {
  core = await serve({ fixture: "home", pace: 5 });
  const socket = new WebSocket(`${core.url.replace("http", "ws")}/live?token=${core.token}`);
  socket.onopen = () => socket.send(JSON.stringify({ db: null, since: 0, post: null, post_since: 0 }));
  const assignments: Partial<Record<number, string>>[] = [];
  const id = await new Promise<number>((done) => {
    socket.onmessage = ({ data }) => {
      const push = JSON.parse(data) as Push;
      if (!("sync" in push)) return;
      if (push.sync.reset) return void send({ key: "a", do: "post", project: 1, body: "拆成几件做", origin: null });
      const post = push.sync.rows.post.find((p) => p.key === "a");
      if (!post) return;
      assignments.push(post.working_on);
      if (post.state === "done") done(post.id);
    };
  });
  socket.close();
  const { rows } = await read(`post=${id}`);
  expect(rows.work.map((w) => w.state)).toEqual(["done", "done", "done"]);
  const [backend, ui, check] = rows.work;
  expect(assignments).toContainEqual({ [backend.owner]: backend.title, [ui.owner]: ui.title });
  expect(assignments).toContainEqual({ [check.owner]: check.title });
  expect(assignments.at(-1)).toEqual({});
  expect(rows.work[2].after).toEqual([rows.work[0].id, rows.work[1].id]);
  for (const w of rows.work) expect(rows.comment.find((c) => c.id === w.id)?.parent).toBeNull();
  expect(rows.post.find((p) => p.id === id)).toMatchObject({ work: ["done", "done", "done"], news: true, working: [] });
});

test("asks the boss, and an option answers it", async () => {
  core = await serve({ fixture: "home", pace: 5 });
  const { id } = (await (await send({ key: "a", do: "post", project: 1, body: "你来选", origin: null })).json()) as Did;
  const state = async () => (await read()).rows.post.find((p) => p.id === id)?.state;
  await expect.poll(state).toBe("asking");
  const [question] = (await read(`post=${id}`)).rows.question;
  await send({ key: "b", do: "answer", question: question.id, option: 1, body: null });
  await expect.poll(state).toBe("done");
  const { rows } = await read(`post=${id}`);
  expect(rows.question[0]).toMatchObject({ state: "answered", picked: 1 });
  expect(rows.comment.find((c) => c.id === rows.question[0].answer)?.parent).toBe(question.id);
});

test("a comment becomes its own post, and a post joins another", async () => {
  core = await serve({ fixture: "post", pace: 5 });
  const origin = { post: 1, comment: 5 };
  const { id } = (await (await send({ key: "a", do: "post", project: 1, body: "", origin })).json()) as Did;
  const post = async () => (await read()).rows.post.find((p) => p.id === id);
  expect(await post()).toMatchObject({ origin, body: expect.stringContaining("切回来") });
  await expect.poll(async () => (await post())?.state).toBe("done");
  expect(await post()).toMatchObject({ news: true, working: [] });
  await send({ key: "read", do: "seen", post: id });
  expect((await post())?.news).toBe(false);
  await send({ key: "b", do: "join", post: id, into: 7 });
  expect(await post()).toMatchObject({ state: "done", joined: 7, result: null });
});

test("refuses with a code", async () => {
  core = await serve({ fixture: "empty" });
  const answer = await send({ key: "a", do: "say", post: 9, parent: null, body: "在吗" });
  expect(answer.status).toBe(404);
  expect(await answer.json()).toMatchObject({ code: "not_found" });
});

test("serves /changes, /changes/file, /changes/image and gone refusal", async () => {
  core = await serve({
    fixture: "post",
    changes: {
      "work:2": {
        files: [
          {
            path: "a.ts",
            kind: "changed",
            added: 2,
            removed: 1,
            type: "text",
            patch: "@@ -1,1 +1,2 @@\n-old\n+new\n+more\n",
            cut: true,
          },
          { path: "shot.png", kind: "added", added: 0, removed: 0, type: "image" },
          { path: "font.woff2", kind: "changed", added: 0, removed: 0, type: "binary" },
        ],
        total: 2500,
      },
      "work:7": "gone",
    },
  });

  // Post-level synthesized changes from fixture works
  const postList = await fetch(`${core.url}/changes?post=1`, { headers: headers() });
  expect(postList.status).toBe(200);
  const postData = (await postList.json()) as { files: Array<{ path: string; type: string }>; total: number };
  expect(postData.files.some((f) => f.path === "crates/daemon/src/bridge.rs")).toBe(true);
  expect(postData.total).toBe(postData.files.length);

  // Synthesized text patch for post file
  const synthPatch = await fetch(
    `${core.url}/changes/file?post=1&path=${encodeURIComponent("crates/daemon/src/bridge.rs")}`,
    { headers: headers() },
  );
  expect(synthPatch.status).toBe(200);
  expect(await synthPatch.json()).toMatchObject({ patch: expect.stringContaining("@@"), cut: false });

  // Custom work changes with cut text, image, binary, and total > files.length
  const workList = await fetch(`${core.url}/changes?work=2`, { headers: headers() });
  expect(await workList.json()).toMatchObject({
    total: 2500,
    files: expect.arrayContaining([expect.objectContaining({ path: "shot.png", type: "image" })]),
  });

  const textRes = await fetch(`${core.url}/changes/file?work=2&path=a.ts`, { headers: headers() });
  expect(await textRes.json()).toEqual({ patch: "@@ -1,1 +1,2 @@\n-old\n+new\n+more\n", cut: true });

  const binRes = await fetch(`${core.url}/changes/file?work=2&path=font.woff2`, { headers: headers() });
  expect(await binRes.json()).toEqual({ patch: "", cut: false });

  const oldImg = await fetch(`${core.url}/changes/image?work=2&path=shot.png&side=old`, { headers: headers() });
  expect(oldImg.status).toBe(404);
  const newImg = await fetch(`${core.url}/changes/image?work=2&path=shot.png&side=new`, { headers: headers() });
  expect(newImg.status).toBe(200);
  expect(newImg.headers.get("content-type")).toContain("image/");

  const goneRes = await fetch(`${core.url}/changes?work=7`, { headers: headers() });
  expect(goneRes.status).toBe(410);
  expect(await goneRes.json()).toMatchObject({ code: "gone" });
});

test("/find reports more when over 50 matches and filters by section", async () => {
  core = await serve({ fixture: "many" });
  const all = (await (await fetch(`${core.url}/find?project=1&q=测试`, { headers: headers() })).json()) as {
    hits: Array<{ post: number }>;
    more: boolean;
  };
  expect(all.hits).toHaveLength(50);
  expect(all.more).toBe(true);

  const filtered = (await (
    await fetch(`${core.url}/find?project=1&q=微信&section=Question`, { headers: headers() })
  ).json()) as {
    hits: Array<{ post: number }>;
    more: boolean;
  };
  expect(filtered.more).toBe(false);
  expect(filtered.hits.length).toBeGreaterThan(0);
  const { rows } = await read();
  for (const h of filtered.hits) {
    expect(rows.post.find((p) => p.id === h.post)?.section).toBe("Question");
  }
});

test("/find lists posts that are alike when nothing has all the words", async () => {
  core = await serve({ fixture: "post" });
  const find = async (q: string) =>
    (await (
      await fetch(`${core.url}/find?project=1&q=${encodeURIComponent(q)}`, { headers: headers() })
    ).json()) as FindResult;
  const alike = await find("微信 quagga");
  expect(alike.near).toBe(true);
  expect(alike.hits.length).toBeGreaterThan(0);
  expect((await find("微信")).near).toBe(false);
  expect(await find("quagga")).toEqual({ hits: [], more: false, near: false });
});

test("remove refuses when members work unless stop is true, resets sync, and re-adding brings posts back", async () => {
  core = await serve({ fixture: "post" });
  const before = await read();
  const project = before.rows.project[0];
  expect(before.rows.post.length).toBeGreaterThan(0);

  // Fixture `post` has active working members on project 1: stop=false refuses with conflict and count.
  const denied = await send({ key: "rm-1", do: "remove", project: project.id, stop: false });
  expect(denied.status).toBe(409);
  expect(await denied.json()).toMatchObject({
    code: "conflict",
    message: expect.stringMatching(/^\d+ members working or queued$/),
  });
  expect((await read()).rows.project).toHaveLength(1);

  // stop=true removes the project and resets sync so the project and its posts disappear.
  const removed = await send({ key: "rm-2", do: "remove", project: project.id, stop: true });
  expect(removed.status).toBe(200);
  expect(await removed.json()).toMatchObject({ id: project.id });
  const after = await read(`db=${before.db}&since=${before.rev}`);
  expect(after.reset).toBe(true);
  expect(after.rows.project).toEqual([]);
  expect(after.rows.post).toEqual([]);

  // Adding the same folder back restores the project and its old posts with a reset sync.
  const restored = await send({ key: "add-back", do: "project", path: project.path });
  expect(restored.status).toBe(200);
  expect(await restored.json()).toMatchObject({ id: project.id });
  const back = await read(`db=${after.db}&since=${after.rev}`);
  expect(back.reset).toBe(true);
  expect(back.rows.project.map((p) => p.id)).toEqual([project.id]);
  expect(back.rows.post.length).toBe(before.rows.post.length);
});
