// A stand-in for the core: the contract over a fixture kept in memory, with a moderator who answers
// from a script. `pnpm fake [home|post|empty] [--port 47700]`; tests import `serve`.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { pathToFileURL } from "node:url";

import { WebSocketServer } from "ws";

const REFUSED = { invalid: 400, unknown: 401, not_allowed: 403, not_found: 404 };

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
  function moderate(post, parent, first) {
    const session =
      rows.session.find((s) => s.post === post.id && s.member === post.moderator) ??
      insert("session", {
        post: post.id,
        member: post.moderator,
        state: "queued",
        error: null,
        tokens: { input: 0, cached: 0, output: 0 },
      });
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

  // ---------------------------------------------------------------- what the boss can do
  const acts = {
    project({ path }) {
      const name = text(path).split(/[\\/]/).filter(Boolean).at(-1);
      const sections = ["功能", "问题", "设计", "讨论", "提问"];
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
    title: () => refuse("not_allowed", "only the post's moderator gives it a title"),
    solve: () => refuse("not_allowed", "only the post's moderator solves it"),
  };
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
