// A stand-in for the core: the contract over a fixture kept in memory, with a moderator who answers
// from a script: a text with 「拆」 or "split" is done as three pieces of work. `pnpm fake [home|post|empty] [--port 47700]`; tests import `serve`.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { pathToFileURL } from "node:url";

import { WebSocketServer } from "ws";

const REFUSED = { invalid: 400, unknown: 401, not_allowed: 403, not_found: 404, conflict: 409 };

/** @param {{ fixture?: string, port?: number, token?: string, pace?: number }} options `pace`: ms per step of the moderator */
export async function serve({ fixture = "post", port = 0, token = "fake", pace = 900 } = {}) {
  const { db, rows, ...start } = JSON.parse(fs.readFileSync(new URL(`fixtures/${fixture}.json`, import.meta.url)));
  let rev = start.rev;
  const answers = new Map(); // key → the first answer
  const now = new Map(); // session → what it is doing
  const clients = new Map(); // socket → its Watch
  const timers = new Set();

  // ---------------------------------------------------------------- rows
  const nextId = (table) => Math.max(0, ...rows[table].map((r) => r.id)) + 1;
  const find = (table, id) => rows[table].find((r) => r.id === id) ?? refuse("not_found", `no ${table} ${id}`);
  const touch = (row, change = {}) => Object.assign(row, change, { rev: ++rev });
  const insert = (table, row) => {
    rows[table].push(touch({ id: nextId(table), rev: 0, ...row }));
    return rows[table].at(-1);
  };
  const refuse = (code, message) => {
    throw Object.assign(new Error(message), { code });
  };
  const text = (s) => s?.trim() || refuse("invalid", "the text is empty");

  function sync({ db: theirs, since, post, post_since }) {
    const reset = theirs !== db;
    const after = (table, from) => rows[table].filter((r) => r.rev > (reset ? 0 : from));
    const inside = (table) => (post === null ? [] : after(table, post_since).filter((r) => r.post === post));
    return {
      db,
      rev,
      reset,
      post,
      rows: {
        project: after("project", since),
        member: after("member", since),
        post: after("post", since),
        comment: inside("comment"),
        work: inside("work"),
        session: inside("session"),
      },
    };
  }
  const send = (socket, push) => socket.send(JSON.stringify(push));
  /** Every client gets what changed since its last one. */
  function push() {
    for (const [socket, watch] of clients) {
      send(socket, { sync: sync(watch) });
      Object.assign(watch, { db, since: rev, post_since: rev });
    }
  }
  function doing(session, line) {
    if (line) now.set(session.id, line);
    else now.delete(session.id);
    for (const [socket, watch] of clients)
      if (watch.post === session.post) send(socket, { now: { session: session.id, text: line } });
  }

  // ---------------------------------------------------------------- the moderator
  const later = (steps, f) => {
    const t = setTimeout(() => (timers.delete(t), f()), steps * pace);
    timers.add(t);
  };
  function comment(post, author, parent, body, key = randomUUID()) {
    const c = insert("comment", { key, post: post.id, parent, author, body, created_at: Date.now() });
    touch(post, { last: { by: author, text: body.split("\n")[0] }, active_at: c.created_at });
    return c;
  }
  const sessionOf = (post, member) =>
    rows.session.find((s) => s.post === post.id && s.member === member) ??
    insert("session", {
      post: post.id,
      member,
      state: "queued",
      work: null,
      error: null,
      tokens: { input: 0, cached: 0, output: 0 },
    });
  function moderate(post, parent, first) {
    const session = sessionOf(post, post.moderator);
    if (/拆|split/i.test(first ? post.body : rows.comment.at(-1).body)) return split(post);
    later(1, () => {
      touch(session, { state: "working" });
      touch(post, { working: [post.moderator] });
      push();
      doing(session, "正在看帖子");
    });
    later(2, () => {
      if (first) touch(post, { title: post.title.slice(0, 24), section: find("project", post.project).sections[0] });
      push();
      doing(session, "正在写回复");
    });
    later(4, () => {
      comment(post, post.moderator, parent, "这是假后台的回复。\n\n- 真的版主会在这里回答\n- 答完就解决这个帖子");
      const { tokens } = session;
      touch(session, {
        state: "resting",
        tokens: { input: tokens.input + 1200, cached: tokens.cached + 15000, output: tokens.output + 300 },
      });
      touch(post, { state: "done", result: "假后台已经回答", working: [] });
      doing(session, null);
      push();
    });
  }

  /** Two pieces at the same time, a third after both, then solved. */
  function split(post) {
    const project = find("project", post.project);
    const standing = rows.member.filter((m) => m.project === project.id && m.post === null);
    const helper = (n) =>
      standing[n] ??
      insert("member", {
        project: project.id,
        name: ["mira", "kai"][n],
        form: ["chain", "band"][n],
        engine: "claude",
        model: null,
        role: ["桌面端", "后台"][n],
        post: post.id,
      });
    const works = [];
    const stand = () => ({
      work: rows.work.filter((w) => w.post === post.id).map((w) => w.state),
      working: rows.session.filter((s) => s.post === post.id && s.state === "working").map((s) => s.member),
    });
    const start = (title, owner, after) => {
      const c = comment(post, post.moderator, null, `@${owner.name} ${title}，做完说一句结果。`);
      const work = { id: c.id, post: post.id, title, owner: owner.id, helpers: [], after, last: null };
      insert("work", { ...work, state: after.length ? "waiting" : "doing", result: null, branch: null });
      works.push(rows.work.at(-1));
    };
    const run = (member, work, line) => {
      const session = sessionOf(post, member);
      touch(session, { state: line ? "working" : "resting", work: line ? (work?.id ?? null) : null });
      touch(post, stand());
      push();
      doing(session, line);
    };
    const report = (work, body, n) => {
      comment(post, work.owner, work.id, body);
      const branch = { name: `post-${post.n}/${work.id}`, into: "master", files: n, added: 40 * n, removed: 7 * n };
      touch(work, {
        last: { by: work.owner, text: body },
        branch: { ...branch, folder: `C:/work/${work.id}`, merged: false },
      });
    };
    const steps = [
      [1, () => run(post.moderator, null, "正在看怎么分")],
      [
        2,
        () => {
          start("后台部分", helper(1), []);
          start("界面部分", helper(0), []);
          start("一起验收", helper(1), [works[0].id, works[1].id]);
          run(post.moderator, null, null);
          run(works[0].owner, works[0], "正在改后台");
          run(works[1].owner, works[1], "正在改界面");
        },
      ],
      [
        4,
        () => (
          report(works[0], "后台改好了，测试通过。", 3),
          touch(works[0], { state: "review", result: "后台改好了" })
        ),
      ],
      [4, () => run(works[0].owner, null, null)],
      [5, () => (report(works[1], "界面还差一处对齐。", 2), run(works[1].owner, works[1], "正在对齐"))],
      [6, () => touch(works[0], { state: "done", branch: { ...works[0].branch, folder: null, merged: true } })],
      [
        7,
        () => {
          const branch = { ...works[1].branch, folder: null, merged: true };
          touch(works[1], { state: "done", result: "界面改好了", branch });
          touch(works[2], { state: "doing" });
          run(works[1].owner, null, null);
          run(works[2].owner, works[2], "正在从头走一遍");
        },
      ],
      [
        9,
        () => {
          comment(post, works[2].owner, works[2].id, "走了一遍，没有问题。");
          touch(works[2], { state: "done", result: "走了一遍，没有问题" });
          run(works[2].owner, null, null);
          touch(post, { ...stand(), state: "done", result: "两部分都做完并验收了" });
        },
      ],
    ];
    for (const [at, step] of steps) later(at, () => (step(), touch(post, stand()), push()));
  }

  // ---------------------------------------------------------------- what the boss can do
  const acts = {
    project({ path }) {
      const name = text(path).split(/[\\/]/).filter(Boolean).at(-1);
      const sections = ["Feature", "Issue", "Design", "Discussion", "Question"];
      return rows.project.find((p) => p.path === path) ?? insert("project", { name, path, sections });
    },
    post({ project, body, key }) {
      find("project", project);
      text(body);
      const at = Date.now();
      const id = nextId("post");
      const moderator = insert("member", {
        project,
        name: `mod${id}`,
        form: ["coil", "twist", "cross", "drop"][id % 4],
        engine: "claude",
        model: null,
        role: null,
        post: id,
      });
      const post = insert("post", {
        key,
        project,
        n: Math.max(0, ...rows.post.filter((p) => p.project === project).map((p) => p.n)) + 1,
        title: body.trim().split("\n")[0],
        section: null,
        body,
        author: null,
        moderator: moderator.id,
        state: "doing",
        result: null,
        last: null,
        working: [],
        work: [],
        created_at: at,
        active_at: at,
      });
      moderate(post, null, true);
      return post;
    },
    say({ post: id, parent, body, key }) {
      const post = find("post", id);
      if (parent !== null && find("comment", parent).post !== id) refuse("invalid", "parent is in another post");
      const said = comment(post, null, parent, text(body), key);
      touch(post, { state: "doing", result: null });
      moderate(post, said.id, false);
      return said;
    },
  };
  for (const members of ["title", "solve", "start", "branch", "done", "merge", "drop", "hire"])
    acts[members] = () => refuse("not_allowed", "only a member of the post does this");
  function act(request) {
    if (!request.key) refuse("invalid", "no key");
    if (!Object.hasOwn(acts, request.do)) refuse("invalid", `unknown: ${request.do}`);
    if (!answers.has(request.key)) {
      const { id } = acts[request.do](request);
      answers.set(request.key, { rev, id });
      push();
    }
    return answers.get(request.key);
  }

  // ---------------------------------------------------------------- the wire
  const headers = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization, content-type",
    "content-type": "application/json",
  };
  const server = http.createServer(async (req, res) => {
    const reply = (status, body) => res.writeHead(status, headers).end(body && JSON.stringify(body));
    const { pathname, searchParams: q } = new URL(req.url, "http://fake");
    try {
      if (req.method === "OPTIONS") return reply(204);
      if (req.headers.authorization !== `Bearer ${token}`) refuse("unknown", "no such token");
      if (req.method === "GET" && pathname === "/health") return reply(200);
      if (req.method === "GET" && pathname === "/sync")
        return reply(
          200,
          sync({
            db: q.get("db"),
            since: Number(q.get("since") ?? 0),
            post: q.has("post") ? Number(q.get("post")) : null,
            post_since: Number(q.get("post_since") ?? 0),
          }),
        );
      if (req.method === "POST" && pathname === "/do") {
        let body = "";
        for await (const part of req) body += part;
        return reply(200, act(JSON.parse(body)));
      }
      refuse("not_found", `${req.method} ${pathname}`);
    } catch (e) {
      const code = e.code in REFUSED ? e.code : "invalid";
      reply(REFUSED[code], { code, message: e.message });
    }
  });
  const sockets = new WebSocketServer({
    server,
    path: "/live",
    verifyClient: ({ req }) => new URL(req.url, "http://fake").searchParams.get("token") === token,
  });
  sockets.on("connection", (socket) => {
    socket.on("close", () => clients.delete(socket));
    socket.on("message", (data) => {
      const watch = JSON.parse(data);
      send(socket, { sync: sync(watch) });
      clients.set(socket, { ...watch, db, since: rev, post_since: rev });
      for (const s of rows.session)
        if (s.post === watch.post && now.has(s.id)) send(socket, { now: { session: s.id, text: now.get(s.id) } });
    });
  });
  await new Promise((ok, no) => server.once("error", no).listen(port, "127.0.0.1", ok));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    token,
    /** Cuts every live connection, as a core that restarts does. */
    drop: () => sockets.clients.forEach((s) => s.terminate()),
    close() {
      timers.forEach(clearTimeout);
      sockets.clients.forEach((s) => s.terminate());
      return new Promise((ok) => server.close(ok));
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const at = process.argv.indexOf("--port");
  const fixture = process.argv[2]?.startsWith("--") ? undefined : process.argv[2];
  const { url, token } = await serve({ fixture, port: at < 0 ? 47700 : Number(process.argv[at + 1]) });
  console.log(`fake core at ${url}, token ${token}`);
}
