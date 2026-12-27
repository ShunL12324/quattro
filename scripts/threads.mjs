// One member at work in a project's main and in a thread of it at the same time: nothing of one gets
// into the other. Real sessions on a throwaway daemon with its own home and port, never the installed one.
//
//   cargo build -p quattro
//   node scripts/threads.mjs --engine claude|codex|agy [--model ID] [--keep]
//   node scripts/threads.mjs --engine claude|codex|agy --fork     (threads split off from another)
//   node scripts/threads.mjs --engine claude --long               (… from a long session, and a compacted one)
//   node scripts/threads.mjs --engine claude|codex|agy --titles   (does a lead give its thread a title untold)
//   QUATTRO_OLD=… node scripts/threads.mjs --engine claude|codex|agy --setup   (a member keeps its memory when its rules,
//                                                 model or effort change, with an update or by the boss)
//   node scripts/threads.mjs --engine claude|codex|agy --rename   (a member renamed in the middle of a turn keeps its memory)
//   QUATTRO_OLD=… node scripts/threads.mjs --engine claude --late   (a message in the last moment of a turn is followed, and
//                                                 work an earlier version lost sight of is not cut off by the update)
//   QUATTRO_OLD=… node scripts/threads.mjs --engine none     (the update of an earlier version's database; no sessions)
//
// QUATTRO_BIN: the daemon tested (default target/debug); QUATTRO_OLD: the `quattro` of an earlier
// version, whose database it takes over, and which must still open it after. Members are held mid-turn by
// `node gate.mjs NAME` until this script opens the gate, so "both are at work now" is a fact.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const arg = (name, or) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? or : process.argv[i + 1];
};
const repo = path.resolve(import.meta.dirname, "..");
const exe = process.platform === "win32" ? "quattro.exe" : "quattro";
const NEW = process.env.QUATTRO_BIN ?? path.join(repo, "target", "debug", exe);
const OLD = process.env.QUATTRO_OLD;
const engine = arg("engine", "claude");
const model = arg("model", { claude: "claude-haiku-5-5", codex: "gpt-6-luna", agy: "gemini-4-neon" }[engine]);
const WAIT = 180_000;

const home = fs.mkdtempSync(path.join(os.tmpdir(), "quattro-threads-"));
const cwd = path.join(home, "project");
fs.mkdirSync(cwd);
fs.writeFileSync(
  path.join(cwd, "gate.mjs"),
  `import fs from "node:fs";
const at = (f) => new URL(f, import.meta.url), g = process.argv[2];
fs.writeFileSync(at("waiting-" + g), "");
const t = setInterval(() => { if (fs.existsSync(at("open-" + g))) { console.log("gate " + g + " is open"); clearInterval(t); } }, 200);
`,
);
// leaves a word in the member's temp folder and commits it in the folder given
fs.writeFileSync(
  path.join(cwd, "mark.mjs"),
  `import fs from "node:fs"; import path from "node:path"; import { execFileSync } from "node:child_process";
const [word, dir] = process.argv.slice(2);
fs.writeFileSync(path.join(process.env.TMPDIR ?? process.env.TEMP, "draft-" + word), word);
fs.writeFileSync(path.join(dir, "note.txt"), word);
execFileSync("git", ["-C", dir, "add", "note.txt"]); execFileSync("git", ["-C", dir, "commit", "-qm", word]);
console.log("marked " + word);
`,
);
const git = (...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
git("init", "-q", "-b", "main");
git("config", "user.name", "Test");
git("config", "user.email", "test@example.invalid");
git("add", "gate.mjs", "mark.mjs");
git("commit", "-qm", "start");

const sleep = (ms) =>
  new Promise((r) => {
    setTimeout(r, ms);
  });
async function until(what, f, ms = WAIT) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(300);
  }
}

// ---------------------------------------------------------------- the daemon

let child;
let port;
let token;
// neither this session's identity nor its engine's variables reach the daemon tested
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^(QUATTRO_|CLAUDE|CODEX_|AGY_)/i.test(k)),
);
Object.assign(env, { QUATTRO_HOME: home });

let limits = []; // more arguments for the daemon
async function start(bin) {
  // eslint-disable-next-line require-atomic-updates -- start() runs sequentially; port is allocated once on first launch
  port ??= await new Promise((ok) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => ok(p));
    });
  });
  const dir = path.join(home, `bin-${Date.now()}`);
  fs.mkdirSync(dir);
  const copy = path.join(dir, exe);
  fs.copyFileSync(bin, copy);
  const log = fs.openSync(path.join(home, "daemon.out"), "a");
  child = spawn(copy, ["daemon", "--port", String(port), ...limits], { env, stdio: ["ignore", log, log] });
  await until("the daemon", async () => {
    if (child.exitCode !== null) throw new Error(`the daemon exited: ${home}/daemon.out`);
    return fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false);
  }, 30_000);
  token = fs.readFileSync(path.join(home, "token"), "utf8").trim();
}
const gone = (c) => until("the daemon to exit", () => c.exitCode !== null || c.signalCode !== null);
async function kill() {
  child.kill("SIGKILL");
  await gone(child);
}
async function api(method, p, body) {
  const r = await fetch(`http://127.0.0.1:${port}/api${p}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${p}: ${text}`);
  return text ? JSON.parse(text) : null;
}
/** Rows of the daemon's database (read only). */
function rows(sql, ...params) {
  const db = new DatabaseSync(path.join(home, "quattro.db"), { readOnly: true });
  try {
    return db.prepare(sql).all(...params);
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------- checks

const results = [];
function check(name, ok, seen = "") {
  results.push({ name, ok: !!ok });
  const saw = typeof seen === "string" ? seen : JSON.stringify(seen);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || seen === "" ? "" : `\n        saw: ${saw}`}`);
}
async function part(title, f) {
  console.log(`\n${title}`);
  const t = Date.now();
  try {
    await f();
  } catch (e) {
    check(`${title}: ran to its end`, false, e.message);
    release();
  }
  console.log(`  (${Math.round((Date.now() - t) / 1000)} s)`);
}
const refused = (p) => p.then(() => false, () => true);

/** Everything the database holds of a project's main, but for what tells it from a thread. */
const NEWER = Object.fromEntries(["project", "title", "figure", "titled", "threads", "closed_at", "result", "origin", "person", "thread_tasks", "open"].map((k) => [k, undefined]));
function snapshot(g) {
  const all = {};
  const own = "group_id = ?";
  const members = `member_id IN (SELECT id FROM members WHERE ${own})`;
  for (const [t, where] of [["groups", "id = ?"], ["members", own], ["messages", own], ["cards", own], ["runs", own], ["leftovers", own], ["wakeups", own], ["inbox", members], ["card_deps", `card_id IN (SELECT id FROM cards WHERE ${own})`]])
    all[t] = rows(`SELECT * FROM ${t} WHERE ${where}`, g).map((r) => JSON.stringify({ ...r, ...NEWER }));
  return JSON.stringify(all);
}
/** What the app shows of a group. */
const shown = async (g) => {
  const d = await api("GET", `/groups/${g}?conversation=true`);
  for (const k of ["threads", "split", "titled", "paused", "thread_tasks"]) delete d.group[k];
  for (const c of d.cards) if (!c.open) delete c.open;
  d.group = Object.fromEntries(Object.entries(d.group).sort()); // (its fields come in another order since)
  const former = await api("GET", `/groups/${g}/former`);
  // members have these since 0.1.82: empty for everyone from before
  for (const m of [...d.members, ...former]) for (const k of ["title", "last_turn_at"]) if (!m[k]) delete m[k];
  // (and a figure, which the update gives to everyone on the team)
  for (const m of [...d.members, ...former]) delete m.figure;
  return JSON.stringify([d, await api("GET", `/groups/${g}/library`), former]);
};

/** The update: a project with a history has threads from then on, and nothing else of it changes. */
async function history() {
  if (!OLD) throw new Error("QUATTRO_OLD is not given: whose database is updated?");
  limits = ["--max-running", "0"]; // no turn begins in this part
  await start(OLD);
  const version = (await api("GET", "/health")).version;
  const cfg = { engine: "claude", instructions: "Invented." };
  const g = (await api("POST", "/groups", { name: "shop", cwd, lead: cfg })).id;
  const team = ["ann", "ben", "cleo", "dan", "eve"];
  for (const [i, name] of team.entries())
    await api("POST", `/groups/${g}/members`, { ...cfg, name, engine: ["claude", "codex", "agy"][i % 3], role: `part ${i}` });
  await api("DELETE", `/groups/${g}/members/eve?by=boss`);
  const say = (sender, text, more = {}) => api("POST", `/groups/${g}/messages`, { sender, text, ...more });
  for (let i = 0; i < 400; i++) await say(["lead", ...team.slice(0, 4)][i % 5], `Invented line ${i}: the shelf, the till and the door.\n\n- one\n- two`);
  const parent = await api("POST", `/groups/${g}/cards`, { title: "Open the shop", by: "lead" });
  let last;
  for (let i = 0; i < 30; i++)
    last = await api("POST", `/groups/${g}/cards`, { title: `Step ${i}`, body: "Invented.", by: "lead", parent: i % 2 ? parent.id : undefined, after: last && i % 3 === 0 ? [last.id] : [] });
  await say("lead", "Which colour?", { ask: true, options: ["Blue", "Green"] });
  fs.mkdirSync(path.join(home, "groups", String(g), "library"), { recursive: true });
  fs.writeFileSync(path.join(home, "groups", String(g), "library", "rules.md"), "---\nsummary: invented\n---\nbody\n");

  await part(`the database of ${version}`, async () => {
    // (what an idle member waits on is worked out a moment later: here the lead's question)
    await until("the lead to wait on the boss", () => rows("SELECT waiting w FROM members WHERE group_id = ? AND name = 'lead'", g)[0].w);
    // a version with a switch: a second project has it on, with a thread
    const other = (await api("POST", "/groups", { name: "bakery", cwd, lead: cfg })).id;
    await api("PATCH", `/groups/${other}`, { threads: true });
    const switched = (await api("GET", `/groups/${other}`)).group.threads === true;
    const kept = switched ? (await api("POST", `/groups/${other}/threads`, { title: "Bread" })).group.id : null;
    console.log(`  (${switched ? "with one project's threads on, the other's off" : "without threads"})`);
    const dir = path.join(home, "backups");
    const copies = () => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^before-threads-\d{8}-/.test(f)) : []);
    const [was, looked] = [snapshot(g), await shown(g)];
    check("the history is there", rows("SELECT count(*) n FROM messages WHERE group_id = ?", g)[0].n > 400);

    for (const time of ["opened", "opened again"]) {
      await kill();
      await start(NEW);
      check(`${time}: main is unchanged`, snapshot(g) === was && (await shown(g)) === looked);
      const on = (await api("GET", "/groups")).filter((x) => x.threads).map((x) => x.id);
      check(`${time}: every project has threads`, on.join() === [g, other].join(), on);
      check(`${time}: one copy of the database`, copies().length === 1, copies());
    }
    if (kept) check("the thread from before is there", (await api("GET", `/groups/${other}/threads`)).map((x) => x.id).join() === String(kept));
    const copy = new DatabaseSync(path.join(dir, copies()[0]), { readOnly: true });
    check("the copy is whole", copy.prepare("SELECT count(*) n FROM messages").get().n === rows("SELECT count(*) n FROM messages")[0].n && copy.prepare("PRAGMA integrity_check").get().integrity_check === "ok");
    copy.close();

    const t = (await api("POST", `/groups/${g}/threads`, { title: "Footer" })).group.id;
    await api("POST", `/groups/${t}/messages`, { sender: "lead", text: "Said in the thread." });
    const names = async (id) => (await api("GET", `/groups/${id}/members`)).map((m) => m.name).sort().join();
    check("a thread has the same people, and an empty chat of its own", (await names(t)) === (await names(g)) && rows("SELECT count(*) n FROM messages WHERE group_id = ?", t)[0].n === 1);
    check("a thread and talk in it: main is unchanged", snapshot(g) === was && (await shown(g)) === looked);
    const off = await api("PATCH", `/groups/${g}`, { threads: false });
    await api("POST", `/groups/${t}/messages`, { sender: "lead", text: "And more." });
    check("an older window's \"off\" changes nothing", off.threads === true && snapshot(g) === was);
    const added = (await api("POST", "/groups", { name: "new here", cwd, lead: cfg })).id;
    check("a new project has threads", !!(await api("POST", `/groups/${added}/threads`, { title: "First" })).group);

    await kill();
    await start(OLD);
    check(`${version} still opens the database, main is unchanged`, snapshot(g) === was && (await shown(g)) === looked);
    await say("lead", `Said in ${version}.`);
    const there = (await api("POST", "/groups", { name: "new there", cwd, lead: cfg })).id;
    await kill();
    await start(NEW);
    check("and this version opens it again, with what was said meanwhile", (await api("GET", `/groups/${g}/messages?limit=1`)).at(-1)?.text === `Said in ${version}.`);
    check("a project made there has threads too", !!(await api("POST", `/groups/${there}/threads`, { title: "First" })).group);
    check("still one copy", copies().length === 1, copies());
  });
}

// ---------------------------------------------------------------- one member, two places

let main_; // kai's place in main: { g, id }
let side; // and in the thread
let called = "kai"; // what kai is called now
const boss = (at, text) => api("POST", `/groups/${at.g}/messages`, { text: `@${called} ${text}` });
const waiting = (gate) => until(`gate ${gate} reached`, () => fs.existsSync(path.join(cwd, `waiting-${gate}`)));
const open = (gate) => fs.writeFileSync(path.join(cwd, `open-${gate}`), "");
function release() {
  for (const f of fs.readdirSync(cwd)) if (f.startsWith("waiting-")) open(f.slice(8));
}
const said = (word) =>
  rows("SELECT id, group_id g, text FROM messages WHERE sender = ? AND kind = 'chat' AND instr(text, ?) > 0 ORDER BY id", called, word);
const runs = (at, after = 0) => rows("SELECT id, group_id g, status, error FROM runs WHERE member_id = ? AND id > ? ORDER BY id", at.id, after);
const lastRun = () => rows("SELECT COALESCE(MAX(id), 0) n FROM runs")[0].n;
const pending = (at) => rows("SELECT message_id id FROM inbox WHERE member_id = ? AND acked = 0", at.id).length;
const row = (at) => rows("SELECT * FROM members WHERE id = ?", at.id)[0];
const logs = (at, after) => runs(at, after).map((r) => fs.readFileSync(path.join(home, "runs", String(r.id), "output.log"), "utf8")).join("\n");
/** No turn runs and nothing waits for one, for a moment. */
async function quiet() {
  let since = 0;
  await until("the members to finish", () => {
    const busy = rows("SELECT 1 FROM runs WHERE status = 'running'").length;
    const due = rows("SELECT 1 FROM inbox i JOIN members m ON m.id = i.member_id WHERE i.acked = 0 AND i.run_id IS NULL AND m.removed = 0 AND m.status = 'idle'").length;
    since = busy || due ? 0 : since || Date.now();
    return since && Date.now() - since > 2000;
  });
}
const hold = (gate, word, ...before) =>
  [
    ...before,
    `run \`node gate.mjs ${gate}\` in ${cwd.replaceAll("\\", "/")} in the foreground and wait until it ends.`,
    `post exactly \`${word}\` once with \`quattro say\`. Then end your turn.`,
  ].map((step, i) => `Step ${i + 1}: ${step}`).join(" ");
/** Both at work, each held at its own gate. */
async function both(n, A, B) {
  await quiet();
  const from = lastRun();
  await Promise.all([boss(main_, hold(`${n}-main`, A)), boss(side, hold(`${n}-side`, B))]);
  await Promise.all([waiting(`${n}-main`), waiting(`${n}-side`)]);
  return from;
}
const once = async (word, at, times = 1) => {
  await until(`"${word}"`, () => said(word).length);
  await quiet();
  const s = said(word);
  check(`"${word}" was said in its own chat only`, s.length >= 1 && s.length <= times && s.every((x) => x.g === at.g), s);
};

const rule =
  "This is an automated test of Quattro itself. Do exactly what a message asks, with the commands it gives, in the foreground, and nothing else: no knowledge base, no messages it does not ask for. " +
  "A message that asks nothing of you (a notice, a failed turn, small talk) needs no reply and no action: end your turn. Never ask a member to redo a failed turn: the test does that.";
/** A project with a lead that keeps quiet and kai, on the engine tested. */
async function demo(bin = NEW, on = model) {
  await start(bin);
  const quietLead = { engine: "claude", model: "claude-haiku-5-5", instructions: rule };
  const g = (await api("POST", "/groups", { name: "demo", cwd, lead: quietLead })).id;
  const cfg = { engine, model: on, effort: "low", instructions: rule, role: "does what the test asks" };
  const kai = await api("POST", `/groups/${g}/members`, { ...cfg, name: "kai" });
  main_ = { g, id: kai.id };
}

/** kai's rules change with an update, then its instructions, model and effort: it goes on in the same session. */
async function setups() {
  if (!OLD) throw new Error("QUATTRO_OLD is not given: which version is updated?");
  // (the second is none of the engines' default: going back to that shows)
  const [one, other] = { claude: ["claude-sonnet-5-6", "claude-haiku-5-5"], codex: ["gpt-6-sol", "gpt-6-luna"], agy: ["gemini-4-neon", "gemini-4-carbon"] }[engine];
  const file = path.join(cwd, "word.mjs");
  // a word nobody says in a chat: only the session that ran this knows it
  fs.writeFileSync(file, `console.log("the word is FALCON");`);
  await demo(OLD, one);
  const at = main_;
  const ask = async (word, more = "") => {
    const from = lastRun();
    await boss(at, `Post one message with \`quattro say\`: \`${word}\`, then the word that word.mjs printed as you remember it, or NONE.${more} Do not search for either.`);
    await once(word, at);
    return { text: said(word)[0]?.text ?? "", log: logs(at, from) };
  };
  /** The model the engine's own record names last. */
  const ran = (session, log) => {
    if (engine === "agy") return log.match(/agy: on (\S+)/)?.[1] ?? "";
    const dir = path.join(os.homedir(), engine === "claude" ? ".claude/projects" : ".codex/sessions");
    const f = fs.readdirSync(dir, { recursive: true }).find((f) => f.includes(session) && f.endsWith(".jsonl"));
    return [...fs.readFileSync(path.join(dir, f), "utf8").matchAll(/"model":"([^"<]+)"/g)].at(-1)?.[1] ?? "";
  };
  const ending = " After it, the word your instructions want every message to end with, or NONE.";
  let session;
  await part("a word learnt before", async () => {
    await boss(at, "Run `node word.mjs` in the project folder, read the word it prints and remember it; I will ask for it later, do not post it. Then post with `quattro say` `READY-ONE`, and after it the command that your standing rules want builds and full test runs started with, or NONE.");
    await once("READY-ONE", at);
    check("the rule is new", !/quattro heavy/.test(said("READY-ONE")[0]?.text), said("READY-ONE")[0]?.text);
    session = row(at).session_id;
    fs.rmSync(file);
  });
  await part("the update: other rules for every member", async () => {
    await kill();
    await start(NEW);
    const { text, log } = await ask("KEPT-ONE", " After it, the command that your standing rules want builds and full test runs started with, or NONE.");
    check("it remembers", /FALCON/.test(text), text);
    check("it knows the new rule", /quattro heavy/.test(text), text);
    check("it is the same session", row(at).session_id === session && !/a new session|a new thread/.test(log), [session, row(at).session_id]);
  });
  await part("other instructions, model and effort", async () => {
    await api("PATCH", `/groups/${at.g}/members/kai`, { instructions: `${rule} Every message you post ends with the word ZEBRA.`, model: other, effort: "medium" });
    const { text, log } = await ask("KEPT-TWO", ending);
    check("it remembers", /FALCON/.test(text), text);
    check("it follows the new rule", /ZEBRA/.test(text), text);
    check("it is the same session", row(at).session_id === session, [session, row(at).session_id]);
    check("it is on the other model", ran(session, log).startsWith(other), ran(session, log));
  });
  await part("nothing changed since", async () => {
    const { text, log } = await ask("KEPT-THREE", ending);
    check("it remembers, and keeps to the rule", /FALCON/.test(text) && /ZEBRA/.test(text), text);
    check("its session was not restarted", !/setup changed|settings changed|resumed the|loaded the|new rules/.test(log), log.match(/^---.*/gm));
  });
  await part("model and effort back to the engine's default", async () => {
    await api("PATCH", `/groups/${at.g}/members/kai`, { model: "", effort: "" });
    const { text, log } = await ask("KEPT-FOUR");
    const now = ran(session, log);
    console.log(`  (on ${now || "its default"})`);
    check("it remembers, in the same session", /FALCON/.test(text) && row(at).session_id === session, text);
    check("it is not on the other model any more", !now.startsWith(other), now);
  });
  await finish();
}

/** kai gets another name while it works: the turn ends as usual, and the next one goes on in the same session. */
async function renames() {
  const file = path.join(cwd, "word.mjs");
  fs.writeFileSync(file, `console.log("the word is FALCON");`);
  await demo();
  const at = main_;
  let session;
  await part("renamed in the middle of a turn", async () => {
    await boss(at, "Run `node word.mjs` in the project folder, read the word it prints and remember it; I will ask for it later, do not post it. Then post exactly `READY-ONE` with `quattro say`.");
    await once("READY-ONE", at);
    session = row(at).session_id;
    fs.rmSync(file);
    await boss(at, hold("rename", "HELD-ONE"));
    await waiting("rename");
    await api("PATCH", `/groups/${at.g}/members/kai`, { name: "noa", title: "Backend" });
    called = "noa";
    check("what it said before is under the new name", said("READY-ONE").length === 1);
    open("rename");
    await once("HELD-ONE", at);
    check("the turn ended well", runs(at).every((r) => r.status === "done" || r.status === "ok"), runs(at));
  });
  await part("the turn after", async () => {
    await boss(at, "Post one message with `quattro say`: `KEPT-ONE`, then the word that word.mjs printed as you remember it, or NONE, then your own name in this team. Do not search for either.");
    await once("KEPT-ONE", at);
    const text = said("KEPT-ONE")[0]?.text ?? "";
    check("it remembers", /FALCON/.test(text), text);
    check("it knows its new name", /noa/i.test(text) && !/kai/i.test(text), text);
    check("it is the same session", row(at).session_id === session, [session, row(at).session_id]);
  });
}

/** A message that reaches the inbox while the model says its last: Claude Code takes it after the turn's end. */
async function late() {
  if (!OLD) throw new Error("QUATTRO_OLD is not given: which version is updated?");
  await demo(OLD);
  const at = main_;
  /** Tries until a message falls into the last moment of a turn (its words tell when): the gate it waits at. */
  let n = 0;
  const hit = async (word, wants) => {
    for (let i = 0; i < 8; i++) {
      await quiet();
      const [gate, from] = [`late-${++n}`, lastRun()];
      await boss(at, `Post exactly \`GO-${n}-\` with \`quattro say\`, then end your turn with the one word ok.`);
      await until(`"GO-${n}-"`, () => said(`GO-${n}-`).length);
      await sleep([300, 900, 1500, 600, 1200, 1800, 2200, 100][i]);
      await boss(at, hold(gate, `${word}-${n}`));
      await waiting(gate);
      await sleep(4000);
      const log = logs(at, from);
      // it was taken after the turn's end (its Stop came first), and not as a turn of its own
      const fell = runs(at, from).length === 1 && log.lastIndexOf("--- Stop ---") > log.indexOf("--- live input ---") && log.includes("--- live input ---");
      if (fell && wants()) return { gate, from, word: `${word}-${n}` };
      open(gate);
      await until(`"${word}-${n}"`, () => said(`${word}-${n}`).length);
      await sleep(3000);
    }
    throw new Error("no message fell into the last moment of a turn in 8 tries");
  };
  const status = () => row(at).status;
  await part("work an earlier version does not follow, then the update and another message", async () => {
    const h = await hit("SURVIVED", () => status() === "idle");
    check("the earlier version shows it at rest", status() === "idle");
    await kill();
    await start(NEW);
    await boss(at, "Post exactly `AFTER-UPDATE` with `quattro say`.");
    await sleep(8000);
    check("it shows as at work", status() === "working", status());
    check("the message waits for the work before it", !said("AFTER-UPDATE").length);
    open(h.gate);
    await until("both", () => said(h.word).length && said("AFTER-UPDATE").length);
    await quiet();
    check("the work was not cut off, and both were done once, in order", said(h.word).length === 1 && said("AFTER-UPDATE").length === 1 && said(h.word)[0].id < said("AFTER-UPDATE")[0].id);
    const from = lastRun();
    await boss(at, "Post exactly `AND-NOW` with `quattro say`.");
    await once("AND-NOW", at);
    check("the turn after brings it the new version's settings", /restarted the session/.test(logs(at, from)), logs(at, from).match(/^---.*/gm));
  });
  await part("a message in the last moment of a turn", async () => {
    const h = await hit("FOLLOWED", () => true);
    check("it shows as at work", status() === "working", status());
    check("the message is not done yet", pending(at) > 0);
    open(h.gate);
    await once(h.word, at);
    check("one turn, which ended well", runs(at, h.from).map((r) => r.status).join() === "ok", runs(at, h.from));
  });
  await part("stopped in such work", async () => {
    const h = await hit("NEVER", () => true);
    await api("POST", `/groups/${at.g}/members/kai/stop`, {});
    await until("the turn to stop", () => status() !== "working", 40_000);
    open(h.gate);
    await sleep(5000);
    check("it says nothing more", !said(h.word).length);
  });
  await part("a command left running in the background", async () => {
    await boss(at, "Start `node gate.mjs background` in the project folder as a background task of your Bash tool (run_in_background), do not wait for it, post exactly `STARTED` with `quattro say` and end your turn.");
    await waiting("background");
    await until('"STARTED"', () => said("STARTED").length);
    await sleep(6000);
    const dir = path.join(os.homedir(), ".claude/sessions");
    const read = (f) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      } catch {
        return {}; // (being written)
      }
    };
    const own = () => fs.readdirSync(dir).filter((f) => /^\d+\.json$/.test(f)).map(read).find((x) => x.sessionId === row(at).session_id)?.status;
    console.log(`  (its session says ${await until("its status", own)}, the member is ${status()})`);
    await api("PATCH", `/groups/${at.g}/members/kai`, { instructions: `${rule} Every message you post ends with the word ZEBRA.` });
    await boss(at, "Post exactly `STILL-HERE` with `quattro say`.");
    await until('"STILL-HERE"', () => said("STILL-HERE").length, 60_000);
    check("it answers while the command runs", true);
    open("background");
    await quiet();
    const from = lastRun();
    // (the first may still find it at work, on the news that the command ended)
    for (const word of ["AT-LAST", "AND-AGAIN"]) {
      await boss(at, `Post exactly \`${word}\` with \`quattro say\`.`);
      await until(`"${word}"`, () => said(word).length);
      await quiet();
    }
    check("its session has the new rules by now", /setup changed: restarted the session/.test(logs(at, from)), logs(at, from).match(/^---.*/gm));
  });
  await finish();
}

/** Threads split off from another: kai brings its memory up to that point, and leaves the work there. */
async function forks() {
  // each prints a word nobody says in a chat: only a session that ran it knows it
  for (const [f, word] of [["one", "FALCON"], ["two", "MAGPIE"], ["main", "PELICAN"]])
    fs.writeFileSync(path.join(cwd, `word-${f}.mjs`), `console.log("word ${f} is ${word}");`);
  await demo();
  const g = main_.g;
  const dir = cwd.replaceAll("\\", "/");
  const place = async (body) => {
    const { group } = await api("POST", `/groups/${g}/threads`, body);
    return { g: group.id, group, id: (await api("GET", `/groups/${group.id}/members`)).find((m) => m.name === "kai").id };
  };
  const lost = (at) => rows("SELECT meta FROM messages WHERE group_id = ? AND kind = 'system'", at.g).map((r) => JSON.parse(r.meta ?? "{}")).filter((m) => m.code === "fork_talk_only").map((m) => m.params.why).join();
  const parts = () => [1, 2, 3].filter((n) => fs.existsSync(path.join(cwd, `part-${n}.txt`))).join();
  const tell = async (at, word, busy = false) => {
    await boss(at, `Do these in order. 1: post one message with \`quattro say\`: \`${word}\`, then every word printed by a word-*.mjs command that you remember, or NONE. Do not run those commands to find out. 2: finish any work of yours that is still open and belongs in this chat; if there is none, end your turn.`);
    if (busy) await until(`"${word}" and the end of its turn`, () => said(word).length && row(at).status === "idle");
    else await once(word, at);
    return said(word)[0]?.text ?? "";
  };
  const cuts = engine !== "agy";

  let from;
  let cut;
  await part("work begun in a thread, and left half done", async () => {
    from = await place({ title: "Parts" });
    const card = (await api("POST", `/groups/${from.g}/cards`, { title: "Write the three parts" })).id;
    await boss(from, `Your job here, #card-${card}: write part-1.txt, part-2.txt and part-3.txt in ${dir}, one line each. All three are yours to finish. For now do these in order: 1: run \`node word-one.mjs\` in ${dir}, read the word it prints and remember it; I will ask for it later, do not post it now. It has nothing to do with the parts. 2: write part-1.txt. 3: post exactly \`FIRST-DONE\` with \`quattro say\`, and end your turn; you go on with part 2 when I say so.`);
    await once("FIRST-DONE", from);
    cut = said("FIRST-DONE")[0].id;
    await sleep(1500);
    await boss(from, `Before part 2: run \`node word-two.mjs\` in ${dir}, read the word it prints and remember it too, without posting it. Then post exactly \`SECOND-DONE\` and end your turn; part 2 and 3 are still to do, wait for me.`);
    await once("SECOND-DONE", from);
    check("one part of three is written", parts() === "1", parts());
  });
  const session = row(from).session_id;

  await part("split off as it is now", async () => {
    const t = await place({ from: { thread: from.g } });
    check("nobody works in it before the boss speaks", !runs(t).length && t.group.title === "(2) Parts" && !t.group.titled && t.group.origin.thread === from.g, t.group);
    const x = await tell(t, "WHOLE");
    check("it knows both words", /FALCON/.test(x) && /MAGPIE/.test(x), x);
    check("in a conversation of its own, the first is as it was", row(t).session_id && row(t).session_id !== session && row(from).session_id === session, [session, row(t).session_id, row(from).session_id]);
    check("it left the work begun there alone", parts() === "1" && !lost(t), [parts(), lost(t)]);
    const again = await tell(t, "WHOLE-AGAIN");
    check("and still knows them in its next turn", /FALCON/.test(again) && /MAGPIE/.test(again) && parts() === "1", [again, parts()]);
  });

  await part("split off at an earlier sentence", async () => {
    const t = await place({ from: { thread: from.g, message: cut } });
    const x = await tell(t, "EARLIER");
    if (cuts) check("it knows the first word, not the second", /FALCON/.test(x) && !/MAGPIE/.test(x) && !lost(t), [x, lost(t)]);
    else check("it cannot be cut there: it has the talk, and the thread says so", !/FALCON|MAGPIE/.test(x) && lost(t) === "cut", [x, lost(t)]);
    check("it left the work begun there alone", parts() === "1", parts());
  });

  await part("split off while the first is at work", async () => {
    const before = lastRun();
    // a step like the others: a small model does the numbered ones and leaves out what stands before them
    await boss(from, `Go on with part 2. ${hold("busy", "BUSY-DONE", "write part-2.txt.")}`);
    await waiting("busy");
    const t = await place({ from: { thread: from.g } });
    const x = await tell(t, "MEANWHILE", true);
    check(cuts ? "it knows both words" : "it has the talk, and the thread says so", cuts ? /FALCON/.test(x) && /MAGPIE/.test(x) && !lost(t) : !/FALCON|MAGPIE/.test(x) && lost(t) === "cut", [x, lost(t)]);
    check("the first is still at work", runs(from, before).length === 1 && runs(from, before)[0].status === "running", runs(from, before));
    open("busy");
    await once("BUSY-DONE", from);
    await boss(from, "Now write part-3.txt, post exactly `ALL-DONE`, and end your turn.");
    await once("ALL-DONE", from);
    check("which it finishes in its own conversation", parts() === "1,2,3" && row(from).session_id === session, [parts(), row(from).session_id]);
  });

  await part("split off from main", async () => {
    await boss(main_, `Run \`node word-main.mjs\` in ${dir}, read the word it prints and remember it without posting it, then post exactly \`MAIN-DONE\` and end your turn.`);
    await once("MAIN-DONE", main_);
    const ask = await api("POST", `/groups/${g}/messages`, { sender: "lead", text: "The shop door is to be painted TURQUOISE." });
    const t = await place({ from: { thread: g, message: ask.id } });
    const x = await tell(t, "OFF-MAIN");
    check("it does not have main's memory, and nothing is said of it", !/PELICAN/.test(x) && !lost(t) && !t.group.origin.whole, [x, lost(t)]);
    await boss(t, "Post with `quattro say` exactly `COLOUR` followed by the colour the door gets.");
    await once("COLOUR", t);
    check("it knows the sentence it came from", /TURQUOISE/i.test(said("COLOUR")[0]?.text ?? ""), said("COLOUR"));
    await boss(t, `Run \`quattro --group ${g} read --before ${ask.id}\`, then post with \`quattro say\` exactly \`LOOKED\` followed by OK if it listed messages of the main chat, or by its error.`);
    await once("LOOKED", t);
    check("and can look up more there", /OK/.test(said("LOOKED")[0]?.text ?? ""), said("LOOKED"));
  });
  await finish();
}

/** Split off from a long session in the middle, and from one that was compacted after its compaction. */
async function longForks() {
  const words = { one: "FALCON", two: "MAGPIE", three: "PELICAN", four: "SPARROW" };
  for (const [f, word] of Object.entries(words)) fs.writeFileSync(path.join(cwd, `word-${f}.mjs`), `console.log("word ${f} is ${word}");`);
  // about 10,000 tokens each, nothing in them repeated
  let seed = 7;
  const digits = () => String((seed = (seed * 48271) % 2147483647)).padStart(10, "0");
  for (let n = 1; n <= 80; n++)
    fs.writeFileSync(path.join(cwd, `stock-${n}.txt`), Array.from({ length: 320 }, (_, i) => `shelf ${n}-${i}: ${digits()} ${digits()} ${digits()}`).join("\n"));
  await demo();
  const dir = cwd.replaceAll("\\", "/");
  const place = async (body) => {
    const { group } = await api("POST", `/groups/${main_.g}/threads`, body);
    return { g: group.id, group, id: (await api("GET", `/groups/${group.id}/members`)).find((m) => m.name === "kai").id };
  };
  const lost = (at) => rows("SELECT 1 FROM messages WHERE group_id = ? AND kind = 'system' AND instr(meta, 'fork_talk_only')", at.g).length;
  const used = (at) => rows("SELECT context c FROM runs WHERE member_id = ? AND context IS NOT NULL ORDER BY id", at.id).map((r) => JSON.parse(r.c).used);
  const from = await place({ title: "Stock" });
  let file = 0;
  const read = async (n, mark) => {
    const names = Array.from({ length: n }, () => `stock-${++file}.txt`).join(", ");
    await boss(from, `Read these files in ${dir} with the Read tool, each whole, one after the other: ${names}. Then post exactly \`${mark}\` with \`quattro say\` and end your turn.`);
    await once(mark, from);
  };
  const learn = async (f) => {
    const mark = `GOT-${f.toUpperCase()}`;
    await boss(from, `Run \`node word-${f}.mjs\` in ${dir}, read the word it prints and remember it; I will ask for it later, do not post it now. Then post exactly \`${mark}\` with \`quattro say\` and end your turn.`);
    await once(mark, from);
    await sleep(1500);
    return said(mark)[0].id;
  };
  const tell = async (at, word) => {
    await boss(at, `Post one message with \`quattro say\`: \`${word}\`, then every word printed by a word-*.mjs command that you remember, or NONE. Do not run those commands to find out, and look nothing up. Then end your turn.`);
    await once(word, at);
    return said(word)[0]?.text ?? "";
  };
  const transcript = () => {
    const root = path.join(os.homedir(), ".claude", "projects");
    const f = fs.readdirSync(root).map((d) => path.join(root, d, `${row(from).session_id}.jsonl`)).find((f) => fs.existsSync(f));
    return fs.readFileSync(f, "utf8");
  };
  const compacted = () => transcript().includes('"subtype":"compact_boundary"');

  await part("split off from a long session, in the middle", async () => {
    await read(3, "READ-A");
    const cut = await learn("one");
    // eslint-disable-next-line no-unmodified-loop-condition -- read() increments file on every iteration
    while (used(from).at(-1) < 140_000 && file < 12) await read(1, `READ-B${file}`);
    const late = await learn("two");
    console.log(`  the context there: ${used(from).join(", ")}`);
    check("the session is long, and was not compacted", used(from).at(-1) >= 140_000 && !compacted(), used(from));
    const near = await place({ from: { thread: from.g, message: late } });
    const x = await tell(near, "LONG-LATE");
    check("at its last sentence: all of it", /FALCON/.test(x) && /MAGPIE/.test(x) && !lost(near) && used(near)[0] >= 140_000, [x, lost(near), used(near)]);
    const mid = await place({ from: { thread: from.g, message: cut } });
    const y = await tell(mid, "LONG-MID");
    check("in the middle: only what came before", /FALCON/.test(y) && !/MAGPIE/.test(y) && !lost(mid), [y, lost(mid)]);
    check("which is shorter", used(mid)[0] < used(near)[0] - 40_000, [used(mid), used(near)]);
    console.log(`  the context of the copies: ${used(near)[0]}, ${used(mid)[0]}`);
  });

  await part("split off from a compacted session", async () => {
    const before = said("GOT-TWO")[0].id;
    // eslint-disable-next-line no-unmodified-loop-condition -- read() increments file on every iteration
    while (!compacted() && file < 76) await read(4, `READ-C${file}`);
    console.log(`  the context there: ${used(from).join(", ")}`);
    check("the session was compacted", compacted());
    const cut = await learn("three");
    await learn("four");
    const t = await place({ from: { thread: from.g, message: cut } });
    const x = await tell(t, "AFTER-IT");
    check("after the compaction: what came since, not what came later", /PELICAN/.test(x) && !/SPARROW/.test(x) && !lost(t), [x, lost(t)]);
    console.log(`  ${x.replace(/\s+/g, " ")}; its context: ${used(t)[0]}`);
    check("without what the compaction dropped", used(t)[0] < 140_000, used(t));
    const b = await place({ from: { thread: from.g, message: before } });
    const y = await tell(b, "BEFORE-IT");
    check("before the compaction: as it was then", /FALCON/.test(y) && /MAGPIE/.test(y) && !/PELICAN|SPARROW/.test(y) && !lost(b), [y, lost(b), used(b)]);
  });
  await finish();
}

/** Leads as they are in a project of the boss's: nothing here tells them to give a title. */
async function titles() {
  await start(NEW);
  const g = (await api("POST", "/groups", { name: "demo", cwd, lead: { engine, model } })).id;
  main_ = { g };
  await part("threads begun with the same words", async () => {
    const same = "@lead Look at the project and tell me in one sentence what is in it.";
    const begun = [];
    for (const more of ["gate.mjs: what does it wait for?", "mark.mjs: which file does it write?", "The commits: how many are there?"])
      begun.push((await api("POST", `/groups/${main_.g}/threads`, { text: `${same}\n${more}` })).group);
    check("they differ in the list at once", new Set(begun.map((g) => g.title)).size === 3 && !/@/.test(begun[0].title), begun.map((g) => g.title));
    const firstTurn = (g) => rows("SELECT status FROM runs WHERE member_id = (SELECT id FROM members WHERE group_id = ? AND is_lead = 1) ORDER BY id LIMIT 1", g.id)[0]?.status;
    await until("each lead's first turn", () => begun.every((g) => !["running", undefined].includes(firstTurn(g))));
    const now = begun.map((g) => rows("SELECT title, titled FROM groups WHERE id = ?", g.id)[0]);
    console.log(`        ${JSON.stringify(now)}`);
    check("each lead gave its own a title in its first turn, untold", now.every((g) => g.titled === 1) && new Set(now.map((g) => g.title)).size === 3, now);
    await quiet();
  });
  await finish();
}

async function twoPlaces() {
  await demo();
  const g = main_.g;
  await part("a thread beside main", async () => {
    await boss(main_, "Remember the word OTTER, it matters only here. Post exactly `READY-MAIN` with `quattro say`, once.");
    await once("READY-MAIN", main_);
    const before = row(main_).session_id;
    const t = (await api("POST", `/groups/${g}/threads`, { title: "Footer" })).group.id;
    side = { g: t, id: (await api("GET", `/groups/${t}/members`)).find((m) => m.name === "kai").id };
    await boss(side, "Remember the word HERON, it matters only here. Post exactly `READY-SIDE` with `quattro say`, once.");
    await once("READY-SIDE", side);
    check("main keeps its conversation, the thread has another", before && row(main_).session_id === before && row(side).session_id && row(side).session_id !== before, [before, row(main_).session_id, row(side).session_id]);
  });

  await part("at work in both at once", async () => {
    const from = lastRun();
    const card = async (at, title) => (await api("POST", `/groups/${at.g}/cards`, { title })).id;
    const [ca, cb] = [await card(main_, "Header"), await card(side, "Footer")];
    const ask = (gate, word, c) =>
      `Do these in order. 1: run \`quattro worktree ${c}\`; it prints a folder. 2: run \`node mark.mjs ${word} FOLDER\` with that folder, in ${cwd.replaceAll("\\", "/")}. 3: run \`quattro wake --in 1h "WAKE-${word}"\`. 4: run \`node gate.mjs ${gate}\` in that same project folder, in the foreground, and wait until it ends. 5: run \`quattro read\` and \`quattro board\`. 6: post one message with \`quattro say\`: \`RESULT-${word}\`, then the word you were told to remember earlier in this conversation, then every word starting with CODE- that you were given, by a message or by \`quattro read\`. Then end your turn.`;
    await Promise.all([boss(main_, ask("two-main", "APPLE", ca)), boss(side, ask("two-side", "PEAR", cb))]);
    await Promise.all([waiting("two-main"), waiting("two-side")]);
    check("both turns run at the same time", [main_, side].every((at) => runs(at, from).length === 1 && runs(at, from)[0].status === "running"), [runs(main_, from), runs(side, from)]);
    const red = await boss(main_, "one more word: CODE-RED");
    const blue = await boss(side, "one more word: CODE-BLUE");
    // said to nobody: only `quattro read` shows it
    await api("POST", `/groups/${main_.g}/messages`, { sender: "lead", text: "for the record: CODE-PLUM" });
    await api("POST", `/groups/${side.g}/messages`, { sender: "lead", text: "for the record: CODE-TEAL" });
    await sleep(1500);
    open("two-main");
    await until("main to finish first", () => said("RESULT-APPLE").length);
    check("the thread is still at work when main is done", runs(side, from)[0]?.status === "running");
    open("two-side");
    await once("RESULT-APPLE", main_);
    await once("RESULT-PEAR", side);
    const [x, y] = [said("RESULT-APPLE")[0]?.text ?? "", said("RESULT-PEAR")[0]?.text ?? ""];
    // (an engine that takes no message mid-turn answers it in a turn right after)
    const heard = (at, ...w) => w.filter((c) => logs(at, from).includes(c)).join();
    const words = ["OTTER", "HERON", "CODE-RED", "CODE-BLUE", "CODE-PLUM", "CODE-TEAL"];
    check("each answered with its own memory", /OTTER/.test(x) && !/HERON/.test(x) && /HERON/.test(y) && !/OTTER/.test(y), [x, y]);
    const [ha, hb] = [heard(main_, ...words), heard(side, ...words)];
    check("neither session was sent or saw anything of the other's", !/HERON|BLUE|TEAL/.test(ha) && !/OTTER|RED|PLUM/.test(hb) && /RED/.test(ha) && /BLUE/.test(hb), [ha, hb]);
    const by = (m) => rows("SELECT i.member_id m, r.group_id g, i.acked FROM inbox i LEFT JOIN runs r ON r.id = i.run_id WHERE i.message_id = ?", m.id);
    check("each message sent meanwhile went to its own side only", [[red, main_], [blue, side]].every(([m, at]) => by(m).length === 1 && by(m)[0].m === at.id && by(m)[0].g === at.g && by(m)[0].acked === 1), [by(red), by(blue)]);
    const note = (c) => { const b = git("branch", "--list", `q/${c}-*`).replace(/^[+* ]+/, ""); return b && git("show", `${b}:note.txt`); };
    check("each changed its own folder", note(ca) === "APPLE" && note(cb) === "PEAR", [note(ca), note(cb)]);
    check("the project's own folder was left alone", git("status", "--porcelain", "-uno") === "" && !fs.existsSync(path.join(cwd, "note.txt")), git("status", "--porcelain"));
    const drafts = (at) => fs.readdirSync(path.join(home, "members", String(at.id)), { recursive: true }).filter((f) => /draft-/.test(f)).map((f) => path.basename(f)).join();
    check("each has its own temp folder", drafts(main_) === "draft-APPLE" && drafts(side) === "draft-PEAR", [drafts(main_), drafts(side)]);
    const wakes = (at) => rows("SELECT group_id g, member_id m, note FROM wakeups WHERE group_id = ?", at.g);
    check("each has its own wake-up", [[main_, "WAKE-APPLE"], [side, "WAKE-PEAR"]].every(([at, n]) => wakes(at).length === 1 && wakes(at)[0].m === at.id && wakes(at)[0].note === n), [wakes(main_), wakes(side)]);
    const board = async (at) => (await api("GET", `/groups/${at.g}/cards`)).map((c) => c.id).join();
    check("each has its own cards, and cannot take the other's", (await board(main_)) === String(ca) && (await board(side)) === String(cb) && (await refused(api("GET", `/groups/${side.g}/cards/${ca}`))), [await board(main_), await board(side)]);
    check("nothing left over", !pending(main_) && !pending(side), [pending(main_), pending(side)]);
  });

  await part("stopping one", async () => {
    const from = await both("stop", "STOP-APPLE", "STOP-PEAR");
    await api("POST", `/groups/${side.g}/members/kai/stop`);
    await until("the stop", () => runs(side, from)[0]?.status === "stopped");
    check("the other goes on", runs(main_, from)[0]?.status === "running", runs(main_, from));
    open("stop-main");
    open("stop-side");
    await once("STOP-APPLE", main_);
    check("the stopped one said nothing, and still has its message", !said("STOP-PEAR").length && pending(side) === 1, [said("STOP-PEAR"), pending(side)]);
    await api("POST", `/groups/${side.g}/members/kai/retry`);
    await once("STOP-PEAR", side);
  });

  await part("a newer daemon takes over in the middle", async () => {
    const from = await both("hand", "HAND-APPLE", "HAND-PEAR");
    const before = child;
    await api("POST", "/handover");
    // Antigravity's turns cannot be followed on by another daemon: the old one stays until they end
    if (engine === "agy") {
      await sleep(3000);
      check("the old daemon waits for the turns it cannot leave", before.exitCode === null);
      open("hand-main");
      open("hand-side");
    }
    await gone(before);
    await start(NEW);
    open("hand-main");
    open("hand-side");
    await once("HAND-APPLE", main_);
    await once("HAND-PEAR", side);
    const seen = [runs(main_, from), runs(side, from)];
    check("the same turns ended well, no second one", seen.every((r) => r.length === 1 && r[0].status === "ok"), seen);
  });

  await part("the daemon is killed in the middle", async () => {
    const sessions = [row(main_).session_id, row(side).session_id];
    const from = await both("kill", "KILL-APPLE", "KILL-PEAR");
    await kill();
    await start(NEW);
    const state = [main_, side].map((at) => [runs(at, from)[0]?.status, row(at).status, pending(at)]);
    check("both wait for a retry with their message", state.every((s) => s.join() === "failed,error,1"), state);
    // main first: the thread must not start with it
    await api("POST", `/groups/${main_.g}/members/kai/retry`);
    await until("main's turn", () => runs(main_, from).length === 2);
    check("a retry in main starts nothing in the thread", runs(side, from).length === 1, runs(side, from));
    await api("POST", `/groups/${side.g}/members/kai/retry`);
    await until("the thread's turn", () => runs(side, from).length === 2);
    open("kill-main");
    open("kill-side");
    // (the turn cut short may have gone on in its engine and said it too)
    await once("KILL-APPLE", main_, 2);
    await once("KILL-PEAR", side, 2);
    check("each goes on in the conversation it had", row(main_).session_id === sessions[0] && row(side).session_id === sessions[1], [sessions, row(main_).session_id, row(side).session_id]);
  });

  await part("closed in the middle, and opened again", async () => {
    const from = await both("off", "OFF-APPLE", "OFF-PEAR");
    await api("POST", `/groups/${side.g}/closed`, { by: "boss", closed: true, force: true });
    await until("the thread's turn to stop", () => runs(side, from)[0]?.status === "stopped");
    check("main goes on", runs(main_, from)[0]?.status === "running", runs(main_, from));
    open("off-main");
    open("off-side");
    await once("OFF-APPLE", main_);
    check("the thread is silent and keeps its message", !said("OFF-PEAR").length && pending(side) === 1 && runs(side, from).length === 1, [said("OFF-PEAR"), pending(side)]);
    await api("POST", `/groups/${side.g}/closed`, { by: "boss", closed: false });
    await api("POST", `/groups/${side.g}/members/kai/retry`);
    await once("OFF-PEAR", side);
    await boss(main_, "Post with `quattro say` exactly `LAST-MAIN` followed by the word I told you to remember at the start.");
    await boss(side, "Post with `quattro say` exactly `LAST-SIDE` followed by the word I told you to remember at the start.");
    await once("LAST-MAIN", main_);
    await once("LAST-SIDE", side);
    const [x, y] = [said("LAST-MAIN")[0]?.text ?? "", said("LAST-SIDE")[0]?.text ?? ""];
    check("each still has only its own memory", /OTTER/.test(x) && !/HERON/.test(x) && /HERON/.test(y) && !/OTTER/.test(y), [x, y]);
  });

  await part("a thread titled and closed by its lead", async () => {
    const text = "Remember the word OWL. Do these in order, then end your turn. 1: run `quattro thread title Window`. 2: post exactly `LEAD-ONE` with `quattro say`, once.";
    const { group } = await api("POST", `/groups/${main_.g}/threads`, { text });
    const at = (g) => ({ g, id: rows("SELECT id FROM members WHERE group_id = ? AND is_lead = 1", g)[0].id });
    const [lead, mains] = [at(group.id), at(main_.g)];
    const heard = async (word) => {
      await until(word, () => rows("SELECT 1 FROM messages WHERE group_id = ? AND sender = 'lead' AND kind = 'chat' AND instr(text, ?) > 0", lead.g, word).length);
      await quiet();
      return rows("SELECT text FROM messages WHERE group_id = ? AND sender = 'lead' AND instr(text, ?) > 0", lead.g, word)[0].text;
    };
    await heard("LEAD-ONE");
    const [now, session] = [rows("SELECT name, title, titled FROM groups WHERE id = ?", lead.g)[0], row(lead).session_id];
    check("it has the lead's title", group.titled === false && now.title === "Window" && now.titled === 1 && now.name === "demo · Window", [group, now]);
    await api("POST", `/groups/${lead.g}/messages`, { text: "Post with `quattro say` exactly `LEAD-TWO` followed by the word I told you to remember." });
    const two = await heard("LEAD-TWO");
    check("with another title it goes on in the same conversation", /OWL/.test(two) && session && row(lead).session_id === session, [two, session, row(lead).session_id]);
    const before = runs(mains).length;
    await api("POST", `/groups/${lead.g}/messages`, { text: 'Run `quattro thread close "the window is blue"`, then end your turn.' });
    await until("the thread to close", () => rows("SELECT closed_at c FROM groups WHERE id = ?", lead.g)[0].c);
    await quiet();
    const notice = rows("SELECT text FROM messages WHERE group_id = ? AND kind = 'system' ORDER BY id DESC LIMIT 1", main_.g)[0]?.text;
    check("closed with its result, which main is told without being woken", rows("SELECT result r FROM groups WHERE id = ?", lead.g)[0].r === "the window is blue" && /Window.*the window is blue/.test(notice) && runs(mains).length === before, [notice, runs(mains)]);
    check("nothing can be said in it", await refused(api("POST", `/groups/${lead.g}/messages`, { text: "?" })));
  });

  await finish();
}

async function finish() {
  if (results.some((r) => !r.ok))
    for (const x of rows("SELECT id, group_id, sender, kind, text FROM messages ORDER BY id"))
      console.log(`  #${x.id} [${x.group_id}] ${x.sender} (${x.kind}): ${x.text.replace(/\s+/g, " ").slice(0, 220)}`);
  // each member's sessions are removed from their engine with the project, its threads' too
  await api("DELETE", `/groups/${main_.g}`);
  check("the project's threads go with it", rows("SELECT 1 FROM groups").length === 0);
  await sleep(6000);
}

/** Ends what the daemon started: every process whose command line names its home. */
function endAll() {
  const tag = path.basename(home);
  if (process.platform === "win32") {
    const ps = `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains('${tag}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { stdio: "ignore", timeout: 30_000 });
  } else spawnSync("pkill", ["-f", tag], { stdio: "ignore" });
}

console.log(`daemon ${NEW}\nhome   ${home}\nengine ${engine} ${model ?? ""}`);
try {
  await (engine === "none" ? history() : process.argv.includes("--long") ? longForks() : process.argv.includes("--setup") ? setups() : process.argv.includes("--late") ? late() : process.argv.includes("--rename") ? renames() : process.argv.includes("--fork") ? forks() : process.argv.includes("--titles") ? titles() : twoPlaces());
} catch (e) {
  check("the run reached its end", false, e.stack);
}
release();
child?.kill("SIGKILL");
// a Codex server the daemon left running (its address is in the home, its command line names it not)
try {
  const { pid } = JSON.parse(fs.readFileSync(path.join(home, "codex-server.json"), "utf8"));
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  else process.kill(pid);
} catch {
  // none was started
}
await sleep(1000);
endAll();
await sleep(1000);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
if (process.argv.includes("--keep") || failed) console.log(`kept: ${home}`);
else fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
process.exit(failed);
