// A stand-in for the core: the contract over a fixture kept in memory, with a moderator who answers
// from a script: one with 「选」 or "choose" is asked back about, a text with 「拆」 or "split" is done as three pieces of work. `pnpm fake [home|post|empty|many|missing] [--port 47700]`; tests import `serve`.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { WebSocketServer } from "ws";

const here = path.dirname(fileURLToPath(import.meta.url));
const REFUSED = { invalid: 400, unknown: 401, not_allowed: 403, not_found: 404, conflict: 409 };

const read = (fixture) => JSON.parse(fs.readFileSync(path.join(here, `fixtures/${fixture}.json`), "utf8"));

/** `home` after a year: 500 solved posts more, 20 comments in each. 5 of them have something new. */
export function many() {
  const sync = read("home");
  const { member, post, comment } = sync.rows;
  const like = post.find((p) => p.state === "done");
  const parts = [
    "搜索现在会在标题、结果、正文和评论里找，所有词都要出现，顺序不限。",
    "The test failed on Windows only: the folder was still held by a process that had not ended yet.",
    "- 窄窗口下标题会截断，悬停能看到全文\n- 深色和浅色都看过，对比度够",
    "改了 `app/src/pages/Home.tsx` 和 `core/src/store.rs`，没有动别的地方。",
  ];
  const text = (seed, count) => Array.from({ length: count }, (_, i) => parts[(seed + i) % 4]).join("\n\n");
  for (let i = 0; i < 500; i++) {
    const at = like.created_at - (i + 1) * 3_600_000;
    const fresh = i % 100 === 99 ? 4 : 0;
    const id = 1000 + i;
    // (each has a moderator of its own, as real ones do)
    const moderator = { ...member.find((m) => m.id === like.moderator), id, post: id, rev: ++sync.rev };
    member.push(moderator);
    const title = `第 ${500 - i} 件事：${["窄窗口下列表看不全", "Search finds words in any order", "升级后旧数据照常打开"][i % 3]}`;
    const result = ["改好了，测试通过", "Done: both parts are checked", "不用改，本来就是对的"][i % 3];
    const times = {
      created_at: at,
      active_at: at + 20_000,
      done_at: at + 20_000,
      seen_at: at + (fresh ? 15_500 : 30_000),
    };
    const row = { id, key: `many-${id}`, n: -i, title, body: text(i, 2), moderator: id, result, ...times };
    post.push({ ...like, ...row, fresh, news: false, last: { by: id, text: result }, rev: ++sync.rev });
    for (let k = 1; k <= 20; k++) {
      const author = k === 5 || k === 10 ? null : id;
      const said = { id: i * 20 + k, key: `many-${id}-${k}`, post: id, parent: null, author };
      const body = author === null ? "好，就这样改" : text(i + k, 2 + (k % 5));
      comment.push({ ...said, body, created_at: at + k * 1000, rev: ++sync.rev });
    }
  }
  // numbers from 1 on, the oldest first
  [...post].sort((a, b) => a.created_at - b.created_at).forEach((p, i) => (p.n = i + 1));
  return sync;
}

/** @param {{ fixture?: string, port?: number, token?: string, pace?: number }} options `pace`: ms per step of the moderator */
export async function serve({ fixture = "post", port = 0, token = "fake", pace = 900 } = {}) {
  const { db, rows, ...start } = fixture === "many" ? many() : read(fixture === "missing" ? "home" : fixture);
  let rev = start.rev;
  const answers = new Map(); // key → the first answer
  const now = new Map(); // session → what it is doing
  const clients = new Map(); // socket → its Watch
  const timers = new Set();
  const files = [];
  const paused = new Map();

  // ---------------------------------------------------------------- rows
  const nextId = (table) => Math.max(0, ...rows[table].map((r) => r.id)) + 1;
  const find = (table, id) => rows[table].find((r) => r.id === id) ?? refuse("not_found", `no ${table} ${id}`);
  const touch = (row, change = {}) => {
    const done = rows.post.includes(row) && change.state === "done";
    if (rows.post.includes(row) && "state" in change) row.done_at = done ? (row.done_at ?? Date.now()) : null;
    return Object.assign(row, change, { rev: ++rev });
  };
  const insert = (table, row) => {
    rows[table].push(touch({ id: nextId(table), rev: 0, ...row }));
    return rows[table].at(-1);
  };
  const refuse = (code, message) => {
    throw Object.assign(new Error(message), { code });
  };
  const text = (s) => s?.trim() || refuse("invalid", "the text is empty");

  if (fixture === "missing") {
    touch(rows.project[0], { missing: true });
    for (const post of rows.post.filter((p) => p.state === "doing")) {
      const before = { state: post.state, working: post.working, error: post.error, retry_at: post.retry_at };
      const sessions = rows.session.filter((s) => s.post === post.id && ["working", "queued"].includes(s.state));
      const states = sessions.map((s) => s.state);
      touch(post, { state: "halted", error: "The project folder is missing", working: [], retry_at: null });
      sessions.forEach((s) => touch(s, { state: "halted" }));
      paused.set(post.id, () => {
        touch(post, before);
        sessions.forEach((s, i) => touch(s, { state: states[i] }));
      });
    }
  }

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
        question: inside("question"),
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
    const fresh = post.fresh + (author === null ? 0 : 1);
    touch(post, { last: { by: author, text: body.split("\n")[0] }, fresh, active_at: c.created_at });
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
      changed: [],
    });
  function moderate(post, parent, first) {
    const session = sessionOf(post, post.moderator);
    if (find("project", post.project).missing) {
      touch(post, { state: "halted", error: "The project folder is missing", working: [] });
      touch(session, { state: "halted" });
      paused.set(post.id, () => {
        touch(post, { state: "doing", error: null });
        touch(session, { state: "queued" });
        moderate(post, parent, first);
      });
      return;
    }
    if (/选|choose/i.test(first ? post.body : "")) return ask(post);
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

  /** Asks the boss, and is solved by the answer. */
  function ask(post) {
    later(1, () => {
      const c = comment(post, post.moderator, null, "两种都行，选一种。我建议第一种，以后好改。");
      const options = ["先做简单的", "一次做完整"];
      const open = { state: "open", picked: null, answer: null };
      insert("question", { id: c.id, post: post.id, work: null, options, best: 0, ...open });
      touch(sessionOf(post, post.moderator), { state: "resting" });
      touch(post, { state: "asking", news: true });
      push();
    });
  }
  function answered(question, said, picked) {
    touch(question, { state: "answered", picked, answer: said.id });
    const { work } = question;
    if (work !== null) touch(find("work", work), { state: "doing" });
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
        left: false,
      });
    const works = [];
    const stand = () => ({
      work: rows.work.filter((w) => w.post === post.id).map((w) => w.state),
      working: rows.session.filter((s) => s.post === post.id && s.state === "working").map((s) => s.member),
    });
    const start = (title, owner, after) => {
      const c = comment(post, post.moderator, null, `@${owner.name} ${title}，做完说一句结果。`);
      const work = { id: c.id, post: post.id, title, owner: owner.id, helpers: [], after, last: null };
      insert("work", {
        ...work,
        state: after.length ? "waiting" : "doing",
        stopped: false,
        result: null,
        done_at: null,
        dropped: false,
        branch: null,
      });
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
      const paths = Array.from({ length: n }, (_, i) => `src/part-${work.id}/file-${i + 1}.ts`);
      const lines = { files: n, added: 40 * n, removed: 7 * n };
      const branch = { name: `post-${post.n}/${work.id}`, into: "master", ...lines, paths };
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
          touch(works[0], { state: "review", result: "后台改好了", done_at: Date.now() })
        ),
      ],
      [4, () => run(works[0].owner, null, null)],
      [5, () => (report(works[1], "界面还差一处对齐。", 2), run(works[1].owner, works[1], "正在对齐"))],
      [
        6,
        () =>
          touch(works[0], {
            state: "done",
            done_at: Date.now(),
            branch: { ...works[0].branch, folder: null, merged: true },
          }),
      ],
      [
        7,
        () => {
          const branch = { ...works[1].branch, folder: null, merged: true };
          touch(works[1], { state: "done", result: "界面改好了", done_at: Date.now(), branch });
          touch(works[2], { state: "doing" });
          run(works[1].owner, null, null);
          run(works[2].owner, works[2], "正在从头走一遍");
        },
      ],
      [
        9,
        () => {
          comment(post, works[2].owner, works[2].id, "走了一遍，没有问题。");
          touch(works[2], { state: "done", result: "走了一遍，没有问题", done_at: Date.now() });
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
      return rows.project.find((p) => p.path === path) ?? insert("project", { name, path, missing: false, sections });
    },
    move({ project, path }) {
      const row = find("project", project);
      path = text(path);
      if (rows.project.some((p) => p.id !== project && p.path === path)) {
        refuse("conflict", "another project already uses this folder");
      }
      const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
      if (!row.missing && row.path !== path) refuse("conflict", "the original project folder is still present");
      touch(row, { path, name, missing: false });
      for (const [id, resume] of paused) {
        if (find("post", id).project === project) {
          paused.delete(id);
          resume();
        }
      }
      return row;
    },
    post({ project, body, key, origin = null }) {
      find("project", project);
      if (origin) {
        const from = find("post", origin.post);
        body = body.trim() || (origin.comment === null ? from.body : find("comment", origin.comment).body);
      }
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
        left: false,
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
        origin,
        joined: null,
        state: "doing",
        error: null,
        result: null,
        last: null,
        news: false,
        fresh: 0,
        seen_at: at,
        retry_at: null,
        waits_for: null,
        working: [],
        work: [],
        created_at: at,
        active_at: at,
        done_at: null,
      });
      moderate(post, null, true);
      return post;
    },
    say({ post: id, parent, body, key }) {
      const post = find("post", id);
      if (parent !== null && find("comment", parent).post !== id) refuse("invalid", "parent is in another post");
      const said = comment(post, null, parent, text(body), key);
      touch(post, { state: "doing", error: null, retry_at: null, waits_for: null, result: null, joined: null });
      const question = rows.question.find((q) => q.id === parent && q.state === "open");
      if (question) answered(question, said, null);
      moderate(post, said.id, false);
      return said;
    },
    answer({ question: id, option, body, key }) {
      const question = find("question", id);
      if (question.state !== "open") refuse("conflict", "it is not asked any more");
      const picked = option ?? null;
      if (picked !== null && !question.options[picked]) refuse("invalid", `no option ${picked}`);
      const said = acts.say({
        post: question.post,
        parent: id,
        body: body?.trim() || (picked === null ? "" : question.options[picked]),
        key,
      });
      touch(question, { picked });
      return said;
    },
    join({ post: id, into }) {
      const [post, other] = [find("post", id), find("post", into)];
      if (id === into || other.joined !== null) refuse("invalid", "not into that one");
      if (post.work.some((w) => w !== "done")) refuse("conflict", "it has pieces of work that are not done");
      const said = comment(other, null, null, post.body);
      touch(other, { state: "doing", result: null });
      touch(post, { state: "done", joined: into, working: [] });
      moderate(other, said.id, false);
      return said;
    },
    seen: ({ post }) => touch(find("post", post), { news: false, fresh: 0, seen_at: Date.now() }),
    stop({ post: id, work }) {
      const post = find("post", id);
      if (work !== null) {
        for (const s of rows.session.filter((s) => s.post === id && s.work === work)) {
          touch(s, { state: "halted", work: null });
          doing(s, null);
        }
        touch(find("work", work), { stopped: true });
        return post;
      }
      for (const s of rows.session.filter((s) => s.post === id && s.state === "working")) {
        touch(s, { state: "halted", work: null });
        doing(s, null);
      }
      paused.delete(id);
      return touch(post, { state: "halted", error: null, retry_at: null, waits_for: null, working: [] });
    },
    resume({ post: id, work }) {
      const post = find("post", id);
      for (const w of rows.work.filter((w) => w.post === id && w.stopped && (work === null || w.id === work)))
        touch(w, { stopped: false });
      for (const s of rows.session.filter((s) => s.post === id && ["halted", "failed"].includes(s.state)))
        touch(s, { state: "resting", error: null });
      touch(post, { state: "doing", error: null, retry_at: null, waits_for: null });
      moderate(post, null, false);
      return post;
    },
    member({ project, member, name, role, engine, model }) {
      text(name);
      const same = rows.member.some((m) => m.project === project && m.name === name && m.id !== member && !m.left);
      if (same) refuse("conflict", `there is a ${name} already`);
      const now = { name, role, engine, model };
      if (member !== null) return touch(find("member", member), now);
      return insert("member", { project, form: "ruffle", ...now, post: null, left: false });
    },
    leave: ({ member }) => touch(find("member", member), { left: true }),
  };
  for (const members of [
    "title",
    "solve",
    "ask",
    "withdraw",
    "start",
    "branch",
    "place",
    "done",
    "merge",
    "drop",
    "hire",
  ])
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
  const startedAt = Date.now() - (3 * 60 + 12) * 60_000;
  const server = http.createServer(async (req, res) => {
    const reply = (status, body) => res.writeHead(status, headers).end(body && JSON.stringify(body));
    const { pathname, searchParams: q } = new URL(req.url, "http://fake");
    try {
      if (req.method === "OPTIONS") return reply(204);
      if (req.method === "GET" && pathname.startsWith("/file/") && q.get("token") === token) {
        const file = files[Number(pathname.slice(6)) - 1] ?? refuse("not_found", "no such file");
        return res.writeHead(200, { ...headers, "content-type": "application/octet-stream" }).end(file.bytes);
      }
      if (req.headers.authorization !== `Bearer ${token}`) refuse("unknown", "no such token");
      if (req.method === "GET" && pathname === "/health") return reply(200);
      if (req.method === "GET" && pathname === "/about")
        return reply(200, { version: "0.0.0", home: "C:\\Users\\boss\\.quattro-forum", started_at: startedAt });
      // (it answers again at once, as one started anew)
      if (req.method === "POST" && pathname === "/stop") {
        setTimeout(() => sockets.clients.forEach((s) => s.terminate()), pace);
        return reply(204);
      }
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
      if (req.method === "GET" && pathname === "/find") {
        const [project, query] = [Number(q.get("project")), (q.get("q") ?? "").trim().toLowerCase()];
        const name = (id) => rows.member.find((m) => m.id === id)?.name ?? null;
        const by = rows.member.map((m) => m.name).find((n) => query.split(/\s+/).includes(`@${n.toLowerCase()}`));
        const words = by ? query.replace(`@${by.toLowerCase()}`, "").trim() : query;
        const has = (t) => !!t && t.toLowerCase().includes(words);
        const posts = rows.post.filter((p) => p.project === project);
        const found = [
          ...posts
            .filter((p) =>
              by
                ? name(p.author) === by && has(p.body)
                : has(p.title) || has(p.result) || has(p.body) || words === `#${p.n}`,
            )
            .map((p) => ({ post: p.id, comment: null, by: name(p.author), text: p.result ?? p.body.split("\n")[0] })),
          ...rows.comment
            .filter((c) => has(c.body) && (!by || name(c.author) === by) && posts.some((p) => p.id === c.post))
            .map((c) => ({ post: c.post, comment: c.id, by: name(c.author), text: c.body.split("\n")[0] })),
        ];
        return reply(200, query ? found.slice(0, 50) : []);
      }
      if (req.method === "GET" && pathname === "/engines")
        return reply(200, [
          { engine: "claude", missing: null, models: ["opus", "sonnet", "haiku"] },
          { engine: "codex", missing: "没有安装", models: [] },
          { engine: "agy", missing: null, models: ["neon", "carbon"] },
        ]);
      if (req.method === "POST" && pathname === "/file") {
        const parts = [];
        for await (const part of req) parts.push(part);
        const file = { id: files.length + 1, name: q.get("name") ?? "file", bytes: Buffer.concat(parts) };
        files.push(file);
        return reply(200, { id: file.id, name: file.name, size: file.bytes.length });
      }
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
