// A real task, done by Next or by one Claude session alone, measured. See README.md.
//   node app/scripts/bench/run.mjs solo|next 1|2|3|4|5 [--core quattro.exe]
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { phases } from "./phases.mjs";

const BASE = "cb6e931"; // the code every run starts from
const LIMIT = 60 * 60_000;
const QUIET = 6_000; // nothing going on for this long: over, or waiting for the boss
const YES = "你来定，按你觉得最好的做，做完为止。"; // all this boss ever answers
/** What the boss says in the middle, and when (after the start). `answer`: what an answer to it holds. */
const DRAFTS = {
  text: "顺便问一下：草稿现在存在哪，键名是怎么拼的？只回答，不用改。",
  answer: /quattro\.forum\.draft/,
};
const DAYS = {
  text: "另外一件事，和草稿没关系：前天的时间现在显示成日期，改成「前天」，英文是 `2 days ago`；帖子页里带钟点的也一样，`前天 09:05`。更早的照旧。",
  answer: /前天/,
};
const ASIDES = {
  3: [
    { at: 45_000, ...DRAFTS },
    { at: 90_000, ...DAYS },
  ],
  4: [
    { at: 60_000, ...DRAFTS },
    { at: 180_000, ...DAYS, text: DAYS.text.replace("和草稿", "和备份") },
  ],
  5: [
    { at: 60_000, ...DRAFTS },
    { at: 180_000, ...DAYS, text: DAYS.text.replace("和草稿", "和表格") },
  ],
};

const [who, task, ...rest] = process.argv.slice(2);
const core = rest[rest.indexOf("--core") + 1];
if (
  !["solo", "next"].includes(who) ||
  !["1", "2", "3", "4", "5"].includes(task) ||
  (who === "next" && !rest.includes("--core"))
) {
  console.error("run.mjs solo|next 1|2|3|4|5 [--core quattro.exe]");
  process.exit(2);
}
const here = import.meta.dirname;
const root = path.resolve(here, "../../..");
const id = `bench-${who}-${task}-${randomUUID().slice(0, 6)}`;
const dir = path.join(process.env.BENCH_DIR ?? os.tmpdir(), id);
const repo = path.join(dir, "quattro");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8" }).trim();
const sh = (cmd) => spawnSync(cmd, { cwd: repo, shell: true, encoding: "utf8" });
/** Nothing of the session or the Quattro this is started from. */
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(QUATTRO_|CLAUDE)/i.test(k)));

fs.mkdirSync(dir, { recursive: true });
execFileSync("git", ["clone", "-q", "--no-hardlinks", root, repo]);
git("checkout", "-q", "-B", "master", BASE);
for (const b of git("branch", "--format=%(refname:short)").split("\n")) if (b !== "master") git("branch", "-qD", b);
git("remote", "remove", "origin");
git("config", "user.name", "bench");
git("config", "user.email", "bench@example.invalid");
sh("pnpm install --prefer-offline --frozen-lockfile");
console.log(id, "ready in", dir);

const text = fs.readFileSync(path.join(here, "tasks", `${task}.md`), "utf8");
const asides = ASIDES[task] ?? [];
const agent = who === "solo" ? alone() : await next();
const start = Date.now();
const since = () => Date.now() - start;
let asked = 0;
agent.send(text);
const waits = [];
for (let told = 0; ;) {
  await sleep(500);
  if (told < asides.length && since() >= asides[told].at) {
    agent.send(asides[told].text);
    waits.push({ sent: since(), answer: asides[told].answer });
    told++;
  }
  const said = await agent.said();
  for (const w of waits)
    if (!w.after && said.some((s) => s.at > start + w.sent && w.answer.test(s.text))) w.after = since() - w.sent;
  if (since() > LIMIT) break;
  const quiet = await agent.quiet();
  if (told < asides.length || quiet === null || Date.now() - quiet < QUIET) continue;
  if (!(await agent.wants())) break;
  if (++asked > 5) break;
  agent.send(YES);
  await sleep(3000);
}
const ended = (await agent.quiet()) ?? Date.now();
await agent.end();

// ---- the result, as it is in the project's folder
const check = path.join(repo, "app/src/bench.test.ts");
const quick = sh("pnpm check");
fs.copyFileSync(path.join(here, "checks", `${task}.txt`), check);
const report = path.join(dir, "check.json");
sh(`pnpm exec vitest run app/src/bench.test.ts --reporter=json --outputFile="${report}"`);
fs.rmSync(check);
const tests = fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, "utf8")) : {};
const failed = (tests.testResults ?? []).flatMap((f) =>
  (f.assertionResults ?? []).filter((a) => a.status !== "passed"),
);

// ---- files changed on more than one of the branches that were merged
const touched = {};
const merges = git("log", "--merges", "--format=%H", `${BASE}..HEAD`).split("\n").filter(Boolean);
// (a merge of merges is a whole post)
for (const m of merges.filter((m) => !git("log", "--merges", "--format=%H", `${m}^1..${m}^2`)))
  for (const f of git("diff", "--name-only", `${m}^1...${m}^2`).split("\n").filter(Boolean))
    touched[f] = (touched[f] ?? 0) + 1;

const used = usage(id);
const result = {
  id,
  minutes: +((ended - start) / 60_000).toFixed(1),
  ...used,
  priced: Math.round(2 * used.written + used.fresh + 0.05 * used.cached + 5 * used.output),
  pass: quick.status === 0 && tests.numTotalTests > 0 && !failed.length,
  check: quick.status === 0,
  hidden: `${tests.numPassedTests ?? 0}/${tests.numTotalTests ?? 0}`,
  failed: failed.map((a) => a.fullName),
  asked,
  answered: `${waits.filter((w) => w.after).length}/${waits.length}`,
  answeredAfter: waits.map((w) => (w.after ? Math.round(w.after / 1000) : null)),
  ...(who === "next" ? { phases: phases(path.join(dir, "home"), start, ended) } : {}),
  changedTwice: Object.keys(touched).filter((f) => touched[f] > 1),
};
fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
process.exit(0);

// ---------------------------------------------------------------- one session alone

function alone() {
  const settings = {
    permissions: { deny: ["AskUserQuestion", "EnterPlanMode", "ExitPlanMode"] },
    enabledPlugins: { "cc-wechat@cc-wechat": false },
  };
  const file = path.join(dir, "settings.json");
  fs.writeFileSync(file, JSON.stringify(settings));
  const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"];
  const child = spawn("claude", [...args, "--permission-mode", "bypassPermissions", "--settings", file], {
    cwd: repo,
    env,
  });
  const said = [];
  let idle = null;
  let buffer = "";
  child.stderr.pipe(fs.createWriteStream(path.join(dir, "claude.err")));
  child.stdout.on("data", (d) => {
    buffer += d;
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const l of lines.filter(Boolean)) {
      const v = JSON.parse(l);
      idle = v.type === "result" ? Date.now() : v.type === "assistant" || v.type === "user" ? null : idle;
      for (const c of (v.type === "assistant" && v.message.content) || [])
        if (c.text) said.push({ at: Date.now(), text: c.text });
    }
  });
  return {
    send(text) {
      idle = null;
      child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n");
    },
    said: () => said,
    quiet: () => idle,
    wants: () => /[？?]\s*$/.test(said.at(-1)?.text ?? ""),
    end: async () => {
      fs.writeFileSync(path.join(dir, "said.json"), JSON.stringify(said, null, 2));
      child.stdin.end();
      await sleep(1500);
      child.kill();
    },
  };
}

// ---------------------------------------------------------------- Next, through its core

async function next() {
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  const child = spawn(path.resolve(core), ["core"], { env: { ...env, QUATTRO_FORUM_HOME: home }, stdio: "ignore" });
  const file = path.join(home, "core.json");
  while (!fs.existsSync(file)) await sleep(200);
  await sleep(300);
  const at = JSON.parse(fs.readFileSync(file, "utf8"));
  const call = async (where, body) => {
    const headers = { authorization: `Bearer ${at.token}`, "content-type": "application/json" };
    const r = await fetch(at.url + where, {
      method: body ? "POST" : "GET",
      headers,
      body: body && JSON.stringify(body),
    });
    if (!r.ok) throw new Error(`${where}: ${r.status} ${await r.text()}`);
    return r.json();
  };
  const act = (body) => call("/do", { key: randomUUID(), ...body });
  const project = (await act({ do: "project", path: repo })).id;
  let first = null;
  let busy = Date.now();
  let quiet = null;
  let posts = [];
  let comments = [];
  let questions = [];
  let going = Promise.resolve();
  const look = async () => {
    await going;
    posts = (await call("/sync")).rows.post;
    const rows = await Promise.all(posts.map(async (p) => (await call(`/sync?post=${p.id}`)).rows));
    comments = rows.flatMap((r) => r.comment);
    questions = rows.flatMap((r) => r.question ?? []).filter((q) => q.state === "open");
    const works = rows.flatMap((r) => r.session).some((s) => s.state === "working" || s.state === "queued");
    if (works || Date.now() - busy < 2000) quiet = null;
    else quiet ??= Date.now();
  };
  return {
    // (the boss says everything in the one post; what becomes of it there is Next's to do well)
    send(body) {
      busy = Date.now();
      quiet = null;
      going = going.then(async () => {
        if (first === null) first = (await act({ do: "post", project, body })).id;
        else if (body === YES && questions.length) {
          for (const q of questions) await act({ do: "answer", question: q.id, option: null, body });
        } else await act({ do: "say", post: first, parent: null, body });
      });
    },
    async said() {
      await look();
      return comments.filter((c) => c.author !== null).map((c) => ({ at: c.created_at, text: c.body }));
    },
    quiet: () => quiet,
    wants: () => posts.some((p) => p.state !== "done"),
    async end() {
      fs.writeFileSync(path.join(dir, "said.json"), JSON.stringify({ posts, comments }, null, 2));
      await call("/quit", {}).catch(() => {});
      await sleep(1000);
      child.kill();
      const jobs = path.join(os.homedir(), ".claude/jobs");
      for (const j of fs.readdirSync(jobs)) {
        const state = path.join(jobs, j, "state.json");
        if (!fs.existsSync(state) || !fs.readFileSync(state, "utf8").includes(id)) continue;
        for (const c of ["stop", "rm"]) spawnSync("claude", [c, j], { env });
      }
    },
  };
}

// ---------------------------------------------------------------- tokens, from Claude Code's transcripts

/** Of all sessions whose folder is in this run's, and their subagents; each model response once. */
function usage(id) {
  const all = path.join(os.homedir(), ".claude/projects");
  const files = fs.readdirSync(all).filter((d) => d.includes(id));
  const seen = new Map();
  const sessions = new Set();
  for (const d of files)
    for (const f of fs.readdirSync(path.join(all, d), { recursive: true })) {
      if (!f.endsWith(".jsonl")) continue;
      sessions.add(f);
      for (const line of fs.readFileSync(path.join(all, d, f), "utf8").split("\n")) {
        if (!line.includes('"usage"')) continue;
        const { type, message: m } = JSON.parse(line);
        if (type !== "assistant" || !m?.usage) continue;
        const u = seen.get(m.id) ?? [0, 0, 0, 0, m.model];
        const now = [
          m.usage.input_tokens,
          m.usage.cache_creation_input_tokens,
          m.usage.cache_read_input_tokens,
          m.usage.output_tokens,
        ];
        seen.set(m.id, [...now.map((n, i) => Math.max(n ?? 0, u[i])), m.model]);
      }
    }
  const sum = (i) => [...seen.values()].reduce((a, u) => a + u[i], 0);
  const models = [...new Set([...seen.values()].map((u) => u[4]))];
  return {
    sessions: sessions.size,
    calls: seen.size,
    models,
    fresh: sum(0),
    written: sum(1),
    cached: sum(2),
    output: sum(3),
  };
}
