// A stand-in for the core: the contract over a fixture kept in memory, with a moderator who answers
// from a script: one with 「选」 or "choose" is asked back about, a text with 「拆」 or "split" is done as three pieces of work. `pnpm fake [home|post|empty|many|missing] [--port 47700]`; tests import `serve`.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { WebSocketServer } from "ws";

const here = path.dirname(fileURLToPath(import.meta.url));
const REFUSED = { invalid: 400, unknown: 401, not_allowed: 403, not_found: 404, conflict: 409, gone: 410 };
// a drawing that looks like a code and says nothing
const PHONE_QR = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29"><rect width="29" height="29" fill="#fff"/><path d="${Array.from(
  { length: 441 },
  (_, i) => ((i * 7919) % 13 < 6 ? `M${4 + (i % 21)} ${4 + Math.floor(i / 21)}h1v1h-1z` : ""),
).join("")}"/></svg>`;
const MAX_CHANGE_FILES = 2000;

const IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i;
const BINARY_EXT = /\.(?:woff2?|ttf|otf|pdf|zip|gz|tar|wasm|exe|dll|so|dylib|bin|ico)$/i;

function fileTypeOf(p) {
  if (IMAGE_EXT.test(p)) return "image";
  if (BINARY_EXT.test(p)) return "binary";
  return "text";
}

function fakeSvg(label, accent, bg) {
  const safe = label.replace(/[<>&"]/g, "");
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">` +
      `<rect width="320" height="180" rx="12" fill="${bg}"/>` +
      `<circle cx="96" cy="90" r="38" fill="${accent}" fill-opacity="0.28" stroke="${accent}" stroke-width="3"/>` +
      `<rect x="156" y="64" width="120" height="14" rx="7" fill="${accent}" fill-opacity="0.7"/>` +
      `<rect x="156" y="92" width="84" height="10" rx="5" fill="${accent}" fill-opacity="0.35"/>` +
      `<text x="156" y="132" font-family="sans-serif" font-size="13" fill="${accent}">${safe}</text>` +
      `</svg>`,
  );
}

function makeFakePatch(filePath, kind, added, removed) {
  const baseName = filePath.split("/").at(-1) ?? filePath;
  if (kind === "added") {
    const count = Math.max(1, Math.min(added || 4, 12));
    const lines = Array.from({ length: count }, (_, i) => `+export const line${i + 1} = "${baseName} #${i + 1}";`);
    return `@@ -0,0 +1,${count} @@\n${lines.join("\n")}\n`;
  }
  if (kind === "removed") {
    const count = Math.max(1, Math.min(removed || 3, 10));
    const lines = Array.from({ length: count }, (_, i) => `-// removed from ${baseName} (line ${i + 1})`);
    return `@@ -1,${count} +0,0 @@\n${lines.join("\n")}\n`;
  }
  const delCount = Math.max(1, Math.min(removed || 2, 6));
  const addCount = Math.max(1, Math.min(added || 4, 8));
  const dels = Array.from({ length: delCount }, (_, i) => `-  const prev${i + 1} = readLegacy(${i + 1});`);
  const adds = Array.from(
    { length: addCount },
    (_, i) => `+  const next${i + 1} = readCurrent("${baseName}", ${i + 1});`,
  );
  return [
    `@@ -14,${delCount + 4} +14,${addCount + 4} @@ export function handle(${baseName.replace(/\W+/g, "_")})`,
    ` // ${filePath}`,
    ` export function update(state) {`,
    ...dels,
    ...adds,
    `   return state;`,
    ` }`,
    "",
  ].join("\n");
}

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

/** @param {{ fixture?: string, port?: number, token?: string, pace?: number, changes?: Record<string, "gone" | { files: Array<Record<string, unknown>>, total?: number }>, wechat?: { state: string, qr?: string | null, error?: string | null, waits?: number } }} options `pace`: ms per step of the moderator */
export async function serve({
  fixture = "post",
  port = 0,
  token = "fake",
  pace = 900,
  changes = {},
  wechat: initialWeChat,
} = {}) {
  const {
    db: initialDb,
    rows,
    ...start
  } = fixture === "many" ? many() : read(fixture === "missing" ? "home" : fixture);
  let db = initialDb;
  let resetSeq = 0;
  let rev = start.rev;
  const answers = new Map(); // key → the first answer
  const now = new Map(); // session → what it is doing
  const clients = new Map(); // socket → its Watch
  const timers = new Set();
  const files = [];
  const paused = new Map();
  const removedProjects = new Set();

  // ---------------------------------------------------------------- rows
  const nextId = (table) => Math.max(0, ...rows[table].map((r) => r.id)) + 1;
  const visiblePost = (p) => !removedProjects.has(p.project);
  const find = (table, id) => {
    const row = rows[table].find((r) => r.id === id);
    if (!row) refuse("not_found", `no ${table} ${id}`);
    if (table === "project" && removedProjects.has(row.id)) refuse("not_found", `no ${table} ${id}`);
    if (table === "post" && removedProjects.has(row.project)) refuse("not_found", `no ${table} ${id}`);
    return row;
  };
  const bumpReset = () => {
    db = `${initialDb}-${++resetSeq}`;
  };
  const touch = (row, change = {}) => {
    const done = rows.post.includes(row) && change.state === "done";
    if (rows.post.includes(row) && "state" in change) {
      row.done_at = done ? (row.done_at ?? Date.now()) : null;
      if (!done) row.todo = null;
    }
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
      const before = {
        state: post.state,
        working: post.working,
        working_on: post.working_on,
        error: post.error,
        retry_at: post.retry_at,
      };
      const sessions = rows.session.filter((s) => s.post === post.id && ["working", "queued"].includes(s.state));
      const states = sessions.map((s) => s.state);
      touch(post, {
        state: "halted",
        error: "The project folder is missing",
        working: [],
        working_on: {},
        retry_at: null,
      });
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
    const visiblePostIds = new Set(rows.post.filter(visiblePost).map((p) => p.id));
    const activePost = post !== null && visiblePostIds.has(post) ? post : null;
    const inside = (table) =>
      activePost === null ? [] : after(table, post_since).filter((r) => r.post === activePost);
    return {
      db,
      rev,
      reset,
      post: activePost,
      rows: {
        project: after("project", since).filter((p) => !removedProjects.has(p.id)),
        member: after("member", since).filter((m) => !removedProjects.has(m.project)),
        post: after("post", since).filter(visiblePost),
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
    return t;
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
      touch(post, { state: "halted", error: "The project folder is missing", working: [], working_on: {} });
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
      touch(post, { working: [post.moderator], working_on: {} });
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
      touch(post, { state: "done", news: true, result: "假后台已经回答", working: [], working_on: {} });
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
    const stand = () => {
      const active = rows.session.filter((s) => s.post === post.id && s.state === "working");
      return {
        work: rows.work.filter((w) => w.post === post.id).map((w) => w.state),
        working: active.map((s) => s.member),
        working_on: Object.fromEntries(
          active.filter((s) => s.work !== null).map((s) => [s.member, find("work", s.work).title]),
        ),
      };
    };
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
          touch(post, { ...stand(), state: "done", news: true, result: "两部分都做完并验收了" });
        },
      ],
    ];
    for (const [at, step] of steps) later(at, () => (step(), touch(post, stand()), push()));
  }

  // ---------------------------------------------------------------- what the boss can do
  const acts = {
    project({ path }) {
      const clean = text(path);
      const existing = rows.project.find((p) => p.path === clean);
      if (existing) {
        if (removedProjects.delete(existing.id)) {
          touch(existing);
          bumpReset();
        }
        return existing;
      }
      const name = clean.split(/[\\/]/).filter(Boolean).at(-1);
      const sections = ["Feature", "Issue", "Design", "Discussion", "Question"];
      return insert("project", { name, path: clean, missing: false, sections });
    },
    move({ project, path }) {
      const row = find("project", project);
      path = text(path);
      if (rows.project.some((p) => p.id !== project && !removedProjects.has(p.id) && p.path === path)) {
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
    remove({ project, stop }) {
      const row = find("project", project);
      const posts = rows.post.filter((p) => p.project === project);
      const postIds = new Set(posts.map((p) => p.id));
      const busy = new Set();
      for (const p of posts) {
        for (const m of p.working) busy.add(m);
      }
      for (const s of rows.session) {
        if (postIds.has(s.post) && (s.state === "working" || s.state === "queued")) busy.add(s.member);
      }
      if (busy.size > 0 && !stop) {
        refuse("conflict", `${busy.size} members working or queued`);
      }
      if (busy.size > 0) {
        for (const s of rows.session) {
          if (postIds.has(s.post) && (s.state === "working" || s.state === "queued")) {
            touch(s, { state: "halted", work: null });
            doing(s, null);
          }
        }
        for (const p of posts) {
          paused.delete(p.id);
          if (p.working.length > 0 || p.state === "doing") {
            touch(p, {
              state: p.state === "doing" ? "halted" : p.state,
              working: [],
              working_on: {},
              retry_at: null,
              waits_for: null,
            });
          }
        }
      }
      removedProjects.add(project);
      touch(row);
      bumpReset();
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
        newer: null,
        state: "doing",
        error: null,
        result: null,
        todo: null,
        last: null,
        news: false,
        fresh: 0,
        seen_at: at,
        retry_at: null,
        waits_for: null,
        working: [],
        working_on: {},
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
      touch(post, { state: "done", result: null, todo: null, joined: into, working: [], working_on: {} });
      moderate(other, said.id, false);
      return said;
    },
    ticked({ post: id }) {
      const post = find("post", id);
      return post.todo === null ? post : touch(post, { todo: null });
    },
    seen: ({ post }) => touch(find("post", post), { news: false, fresh: 0, seen_at: Date.now() }),
    stop({ post: id, work }) {
      const post = find("post", id);
      if (work !== null) {
        const stopped = rows.session.filter((s) => s.post === id && s.work === work);
        for (const s of stopped) {
          touch(s, { state: "halted", work: null });
          doing(s, null);
        }
        touch(find("work", work), { stopped: true });
        const working = post.working.filter((member) => !stopped.some((s) => s.member === member));
        const working_on = { ...post.working_on };
        for (const s of stopped) delete working_on[s.member];
        return touch(post, { working, working_on });
      }
      for (const s of rows.session.filter((s) => s.post === id && s.state === "working")) {
        touch(s, { state: "halted", work: null });
        doing(s, null);
      }
      paused.delete(id);
      return touch(post, {
        state: "halted",
        error: null,
        retry_at: null,
        waits_for: null,
        working: [],
        working_on: {},
      });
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

  // ---------------------------------------------------------------- changes
  function parseTarget(q) {
    const hasPost = q.has("post");
    const hasWork = q.has("work");
    if (hasPost === hasWork) refuse("invalid", "give either post or work");
    const kind = hasPost ? "post" : "work";
    const id = Number(q.get(kind));
    if (!Number.isSafeInteger(id) || id <= 0) refuse("invalid", `invalid ${kind}`);
    find(kind, id);
    return { kind, id, key: `${kind}:${id}` };
  }

  function synthWorkFiles(work) {
    const branch = work.branch;
    if (!branch || (!branch.paths?.length && !branch.files)) return [];
    const paths = branch.paths?.length
      ? branch.paths
      : Array.from({ length: Math.min(branch.files, 20) }, (_, i) => `src/work-${work.id}/file-${i + 1}.ts`);
    const n = paths.length;
    return paths.map((p, i) => {
      const type = fileTypeOf(p);
      const kind = i === 0 && n > 2 ? "added" : "changed";
      const added = type === "text" ? Math.max(1, Math.round(branch.added / n)) : 0;
      const removed = type === "text" && kind !== "added" ? Math.max(0, Math.round(branch.removed / n)) : 0;
      return { path: p, kind, added, removed, type };
    });
  }

  function resolveChanges(target) {
    if (Object.hasOwn(changes, target.key)) {
      const entry = changes[target.key];
      if (entry === "gone") refuse("gone", "changes are no longer available");
      const all = entry.files ?? [];
      return { files: all.slice(0, MAX_CHANGE_FILES), total: entry.total ?? all.length };
    }
    if (target.kind === "work") {
      const work = find("work", target.id);
      const list = synthWorkFiles(work);
      return { files: list.slice(0, MAX_CHANGE_FILES), total: Math.max(list.length, work.branch?.files ?? 0) };
    }
    const byPath = new Map();
    for (const work of rows.work.filter((w) => w.post === target.id && !w.dropped)) {
      for (const f of synthWorkFiles(work)) {
        const prev = byPath.get(f.path);
        if (!prev) byPath.set(f.path, { ...f });
        else {
          prev.added += f.added;
          prev.removed += f.removed;
          if (prev.kind === "added" && f.kind === "changed") prev.kind = "added";
        }
      }
    }
    for (const s of rows.session.filter((s) => s.post === target.id)) {
      for (const c of s.changed ?? []) {
        if (!byPath.has(c.path)) {
          const type = fileTypeOf(c.path);
          byPath.set(c.path, {
            path: c.path,
            kind: "changed",
            added: type === "text" ? 6 : 0,
            removed: type === "text" ? 2 : 0,
            type,
          });
        }
      }
    }
    const list = [...byPath.values()];
    return { files: list.slice(0, MAX_CHANGE_FILES), total: list.length };
  }

  // ---------------------------------------------------------------- the wire
  const headers = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization, content-type",
    "content-type": "application/json",
  };
  const startedAt = Date.now() - (3 * 60 + 12) * 60_000;
  // the phone: connecting goes through all its steps by itself, a code is wanted on the way (any but 0 is right)
  let wechat = {
    state: initialWeChat?.state ?? "none",
    qr: initialWeChat?.qr ?? (initialWeChat?.state === "scan" ? PHONE_QR : null),
    error: initialWeChat?.error ?? null,
    waits: initialWeChat?.waits ?? 0,
  };
  let step = null;
  const phone = (state, next) => {
    timers.delete(step);
    clearTimeout(step);
    wechat = { state, qr: state === "scan" ? PHONE_QR : null, error: null, waits: state === "on" ? 2 : 0 };
    if (next) step = later(1, next);
  };
  const connect = () => phone("starting", () => phone("scan", () => phone("confirm", () => phone("code"))));
  const setPhone = (act) => {
    const there = ["on", "off", "expired"].includes(wechat.state);
    if (act.do === "connect") connect();
    else if (act.do === "code") {
      if (wechat.state !== "code") refuse("conflict", "no code is wanted now");
      if (act.code === "0") {
        phone("none");
        wechat.error = "the QR code expired";
      } else phone("on");
    } else if (act.do === "cancel" || act.do === "disconnect") phone("none");
    else if (act.do === "on" || act.do === "off") {
      if (!there) refuse("conflict", "no account is connected");
      phone(act.do);
    } else refuse("invalid", "unknown act");
  };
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
      if (pathname === "/wechat") {
        if (req.method === "POST") {
          let body = "";
          for await (const chunk of req) body += chunk;
          setPhone(JSON.parse(body));
        }
        return reply(200, wechat);
      }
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
        const section = (q.get("section") ?? "").trim() || null;
        const name = (id) => rows.member.find((m) => m.id === id)?.name ?? null;
        const by = rows.member.map((m) => m.name).find((n) => query.split(/\s+/).includes(`@${n.toLowerCase()}`));
        const words = by ? query.replace(`@${by.toLowerCase()}`, "").trim() : query;
        const has = (t) => !!t && t.toLowerCase().includes(words);
        const posts = rows.post.filter((p) => p.project === project && (!section || p.section === section));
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
        if (!query) return reply(200, { hits: [], more: false, near: false });
        if (found.length) return reply(200, { hits: found.slice(0, 50), more: found.length > 50, near: false });
        // (the core weighs what is alike; here one of several words in the title is enough)
        const some = query.startsWith("#") || by ? [] : query.split(/\s+/).filter((w) => w.length > 1);
        const alike = posts.filter((p) => some.some((w) => p.title.toLowerCase().includes(w))).slice(0, 5);
        const hits = alike.map((p) => ({ post: p.id, comment: null, by: name(p.author), text: p.title }));
        return reply(200, { hits, more: false, near: hits.length > 0 });
      }
      if (req.method === "GET" && pathname === "/engines")
        return reply(200, [
          { engine: "claude", missing: null, models: ["opus", "sonnet", "haiku"] },
          { engine: "codex", missing: "codex is not installed", models: [] },
          { engine: "agy", missing: null, models: ["neon", "carbon"] },
        ]);
      if (req.method === "GET" && pathname === "/changes") {
        const target = parseTarget(q);
        const { files: list, total } = resolveChanges(target);
        return reply(200, {
          files: list.map(({ path: p, kind, added, removed, type }) => ({ path: p, kind, added, removed, type })),
          total,
        });
      }
      if (req.method === "GET" && pathname === "/changes/file") {
        const target = parseTarget(q);
        const filePath = q.get("path");
        if (!filePath) refuse("invalid", "path is required");
        const { files: list } = resolveChanges(target);
        const entry = list.find((f) => f.path === filePath) ?? refuse("not_found", `no file ${filePath}`);
        if (entry.type !== "text") return reply(200, { patch: "", cut: false });
        const patch =
          typeof entry.patch === "string"
            ? entry.patch
            : makeFakePatch(entry.path, entry.kind, entry.added, entry.removed);
        return reply(200, { patch, cut: Boolean(entry.cut) });
      }
      if (req.method === "GET" && pathname === "/changes/image") {
        const target = parseTarget(q);
        const filePath = q.get("path");
        const side = q.get("side");
        if (!filePath) refuse("invalid", "path is required");
        if (side !== "old" && side !== "new") refuse("invalid", "side must be old or new");
        const { files: list } = resolveChanges(target);
        const entry = list.find((f) => f.path === filePath);
        if (!entry || entry.type !== "image") refuse("not_found", `no image ${filePath}`);
        if (side === "old" && entry.kind === "added") refuse("not_found", "no old side");
        if (side === "new" && entry.kind === "removed") refuse("not_found", "no new side");
        const custom = side === "old" ? entry.oldImage : entry.newImage;
        if (custom === null) refuse("not_found", `no ${side} image`);
        const contentType = custom?.type ?? "image/svg+xml";
        const body = custom
          ? Buffer.isBuffer(custom.bytes)
            ? custom.bytes
            : Buffer.from(custom.bytes)
          : side === "old"
            ? fakeSvg("Before", "#94949c", "#1b1b1e")
            : fakeSvg("After", "#a3cbb1", "#1b1b1e");
        return res.writeHead(200, { ...headers, "content-type": contentType }).end(body);
      }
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
