// Acceptance of forum mode, gate 1a (#card-942): real Claude Code sessions on a throwaway daemon with
// its own home and port, never the installed one. Takes several minutes and some Claude usage.
//
//   cargo build -p quattro
//   node scripts/forum-1a.mjs [--only two,stop,…] [--model ID] [--keep]
//   node scripts/forum-1a.mjs --engine codex|agy   (the member kai on that engine, the lead on Claude Code:
//                                                   the parts about one member in two topics)
//
// QUATTRO_BIN: the daemon tested (default target/debug); QUATTRO_OLD: one from before forum mode
// (default: the installed one). Each check prints PASS or FAIL; the exit code is the number of FAILs.
//
// Members are held mid-turn by `node gate.mjs NAME`, which waits until this script opens the gate, so
// "both are working now" is a fact and not a matter of timing.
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
const OLD = process.env.QUATTRO_OLD ?? path.join(os.homedir(), ".quattro", "cli", exe);
const engine = arg("engine", "claude");
const model = arg("model", "claude-haiku-5-5");
const only = (arg("only") ?? (engine === "claude" ? undefined : "two,stop,fail,handover,crash"))?.split(",");
/** What kai runs on. */
const own = {
  claude: { engine, model },
  codex: { engine, effort: "low" },
  agy: { engine, model: arg("agy-model", "gemini-4-neon-low") },
}[engine];
const WAIT = 120_000;

const home = fs.mkdtempSync(path.join(os.tmpdir(), "quattro-forum1a-"));
const cwd = path.join(home, "project");
fs.mkdirSync(cwd);
fs.writeFileSync(
  path.join(cwd, "gate.mjs"),
  `import fs from "node:fs";
const g = process.argv[2];
fs.writeFileSync("waiting-" + g, "");
const t = setInterval(() => { if (fs.existsSync("open-" + g)) { console.log("gate " + g + " is open"); clearInterval(t); } }, 200);
`,
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
// neither this session's identity nor its Claude Code variables reach the daemon tested
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^(QUATTRO_|CLAUDE|CODEX_|AGY_)/i.test(k)),
);
Object.assign(env, { QUATTRO_HOME: home });

async function start(bin, extra = ["--topics-per-member", "2"]) {
  port ??= await new Promise((ok) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => ok(p));
    });
  });
  // (named as the command is: members get the folder of a copy of it first in their PATH)
  const dir = path.join(home, `bin-${Date.now()}`);
  fs.mkdirSync(dir);
  const copy = path.join(dir, exe);
  fs.copyFileSync(bin, copy);
  const log = fs.openSync(path.join(home, "daemon.out"), "a");
  child = spawn(copy, ["daemon", "--port", String(port), ...extra], { env, stdio: ["ignore", log, log] });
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
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || seen === "" ? "" : `\n        saw: ${typeof seen === "string" ? seen : JSON.stringify(seen)}`}`);
}
async function part(id, title, f) {
  if (only && !only.includes(id)) return;
  console.log(`\n${id}: ${title}`);
  const t = Date.now();
  try {
    await f();
  } catch (e) {
    check(`${id} ran to its end`, false, e.message);
    release();
  }
  console.log(`  (${Math.round((Date.now() - t) / 1000)} s)`);
}

let g;
let kai;
let lead;
const boss = (text, topic = 0, more = {}) => api("POST", `/groups/${g}/messages`, { text, topic, ...more });
const waiting = (gate) => until(`gate ${gate} reached`, () => fs.existsSync(path.join(cwd, `waiting-${gate}`)));
const open = (gate) => fs.writeFileSync(path.join(cwd, `open-${gate}`), "");
/** Nobody stays held at a gate once its part is over. */
function release() {
  for (const f of fs.readdirSync(cwd)) if (f.startsWith("waiting-")) open(f.slice(8));
}
/** What members said with this word in it: [{ text, topic, from }]. */
const said = (word) =>
  rows("SELECT id, sender, text, COALESCE(topic_id, 0) topic, COALESCE(from_topic, 0) origin FROM messages WHERE kind = 'chat' AND sender != 'boss' AND instr(text, ?) > 0 ORDER BY id", word);
const pending = (m, topic) =>
  rows("SELECT m.id FROM inbox i JOIN messages m ON m.id = i.message_id WHERE i.member_id = ? AND i.acked = 0 AND COALESCE(m.topic_id, 0) = ?", m, topic).length;
const runs = (m, topic, after = 0) =>
  rows("SELECT id, status, error FROM runs WHERE member_id = ? AND topic_id = ? AND id > ? ORDER BY id", m, topic, after);
const lastRun = () => rows("SELECT COALESCE(MAX(id), 0) n FROM runs")[0].n;
/** No turn runs and nothing waits for one, for a moment. */
async function quiet() {
  let since = 0;
  await until("the members to finish", () => {
    const busy = rows("SELECT 1 FROM runs WHERE status = 'running'").length;
    const due = rows(
      `SELECT 1 FROM inbox i JOIN messages m ON m.id = i.message_id JOIN members x ON x.id = i.member_id
       LEFT JOIN sessions s ON s.member_id = i.member_id AND s.topic_id = m.topic_id
       WHERE i.acked = 0 AND i.run_id IS NULL AND x.removed = 0
         AND COALESCE(CASE WHEN m.topic_id IS NULL THEN x.status ELSE s.status END, 'idle') = 'idle'`,
    ).length;
    since = busy || due ? 0 : since || Date.now();
    return since && Date.now() - since > 2500;
  });
}
const session = (m, topic) =>
  topic
    ? rows("SELECT session_id s FROM sessions WHERE member_id = ? AND topic_id = ?", m, topic)[0]?.s
    : rows("SELECT session_id s FROM members WHERE id = ?", m)[0]?.s;
/** Ends a conversation's Claude Code session in the middle of its turn. (Killing its process is not
 *  enough: Claude Code starts it again and the turn goes on.) */
function crash(m, topic, gate) {
  if (engine !== "claude" && m === kai) return killEngine(gate);
  // (written as soon as the session starts; the database has it once the turn ends)
  const state = path.join(home, "members", String(m), ...(topic ? ["topics", String(topic)] : []), "claude.json");
  const id = JSON.parse(fs.readFileSync(state, "utf8")).session;
  return new Promise((ok, no) => {
    spawn("claude", ["stop", id.split("-")[0]], { env, stdio: "ignore", shell: process.platform === "win32" })
      .on("error", no)
      .on("exit", (code) => (code ? no(new Error(`claude stop ${id}: exit ${code}`)) : ok()));
  });
}
/** Kills kai's engine: the Codex app-server, or the Antigravity process above the command held at `gate`. */
function killEngine(gate) {
  if (engine === "codex") {
    const file = path.join(home, "codex-server.json");
    if (!fs.existsSync(file)) return;
    return void spawnSync("taskkill", ["/PID", String(JSON.parse(fs.readFileSync(file, "utf8")).pid), "/T", "/F"], { stdio: "ignore" });
  }
  const ps = `$all = @{}; Get-CimInstance Win32_Process | ForEach-Object { $all[[int]$_.ProcessId] = $_ }
    foreach ($p in $all.Values | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'gate.mjs"? ${gate}' }) {
      while ($p -and $p.Name -ne 'agy.exe') { $p = $all[[int]$p.ParentProcessId] }
      if ($p) { taskkill /PID $p.ProcessId /T /F; exit 0 }
    }
    exit 3`;
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", timeout: 30_000 });
  if (r.status === 3) throw new Error(`no agy process above gate ${gate}`);
}
const hold = (gate, word) =>
  `@kai Step 1: run \`node gate.mjs ${gate}\` with Bash in the foreground (not in the background) and wait until it ends. Step 2: post exactly \`${word}\` once with \`quattro say\`. Then end your turn.`;

let a;
let b;
/** kai at work in both topics, each held at its own gate. */
async function both(n, A, B) {
  await quiet();
  const from = lastRun();
  await Promise.all([boss(hold(`${n}-a`, A), a), boss(hold(`${n}-b`, B), b)]);
  await Promise.all([waiting(`${n}-a`), waiting(`${n}-b`)]);
  return from;
}
const once = async (word, topic) => {
  await until(`"${word}"`, () => said(word).length);
  await quiet();
  const s = said(word);
  check(`"${word}" was said once, in its own topic`, s.length === 1 && s[0].topic === topic && s[0].origin === topic, s);
};

async function group(name, forum) {
  const rule =
    "This is an automated test of Quattro itself. Do exactly what a message asks, with the commands it gives, and " +
    "nothing else: no cards, no knowledge base, no messages it does not ask for. A message that asks nothing of you " +
    "(a notice, a failed turn, small talk) needs no reply and no action: end your turn. The script that runs this test tries failed turns again itself: never ask a member to redo one.";
  const cfg = { engine: "claude", model, instructions: rule };
  const made = await api("POST", "/groups", { name, cwd, lead: { ...cfg, name: "lead", role: "leads the test" } });
  const m = await api("POST", `/groups/${made.id}/members`, { ...cfg, name: "kai", role: "does what the test asks", model: undefined, ...own });
  const l = (await api("GET", `/groups/${made.id}/members`)).find((x) => x.is_lead);
  if (forum) await api("POST", `/groups/${made.id}/forum`, { on: true });
  return { id: made.id, kai: m.id, lead: l.id, leadName: l.name };
}

async function main() {
  console.log(`daemon ${NEW}\nhome   ${home}\nkai    ${JSON.stringify(own)}`);
  await start(NEW);
  const plain = await group("plain", false);
  const f = await group("forum", true);
  [g, kai, lead] = [f.id, f.kai, f.lead];
  const L = `@${f.leadName}`;

  // the topics, with a first turn each: every later part needs conversations that exist
  console.log("\nsetup: two topics");
  const topic = async (title, word) =>
    (await api("POST", `/groups/${g}/topics`, { title, text: `@kai Post exactly \`${word}\` with \`quattro say\`, once.` })).id;
  [a, b] = await Promise.all([topic("Alpha", "READY-A"), topic("Beta", "READY-B")]);
  await once("READY-A", a);
  await once("READY-B", b);
  check("each topic has a session of its own", session(kai, a) && session(kai, b) && session(kai, a) !== session(kai, b));

  await part("two", "one member in two topics: mid-turn messages, `read`", async () => {
    const from = lastRun();
    const ask = (gate, word) =>
      `@kai Step 1: run \`node gate.mjs ${gate}\` with Bash in the foreground and wait until it ends. Step 2: run \`quattro read\`. Step 3: post one message with \`quattro say\`: \`${word}\` followed by every word starting with CODE- that you were given in this conversation, by a message or by \`quattro read\`. Then end your turn.`;
    await Promise.all([boss(ask("two-a", "RESULT-APPLE"), a), boss(ask("two-b", "RESULT-PEAR"), b)]);
    await Promise.all([waiting("two-a"), waiting("two-b")]);
    check("both turns run at the same time", rows("SELECT 1 FROM runs WHERE member_id = ? AND status = 'running'", kai).length === 2);
    const red = await boss("@kai one more word: CODE-RED", a);
    const blue = await boss("@kai one more word: CODE-BLUE", b);
    // said to nobody: only `quattro read` shows it
    const note = (text, t) => api("POST", `/groups/${g}/messages`, { sender: f.leadName, text, topic: t, from_topic: t });
    await note("for the record: CODE-PLUM", a);
    await note("for the record: CODE-TEAL", b);
    open("two-a");
    open("two-b");
    await once("RESULT-APPLE", a);
    await once("RESULT-PEAR", b);
    const [x, y] = [said("RESULT-APPLE")[0]?.text ?? "", said("RESULT-PEAR")[0]?.text ?? ""];
    check("each worked with its mid-turn message and what `read` showed", /RED/.test(x) && /PLUM/.test(x) && /BLUE/.test(y) && /TEAL/.test(y), [x, y]);
    // not by what the model repeats: which turn the daemon gave each message to, and everything
    // the session was sent or saw (the turn's log)
    const by = (m) => rows("SELECT r.topic_id t, r.id > ? now FROM inbox i JOIN runs r ON r.id = i.run_id WHERE i.message_id = ?", from, m.id);
    check("each mid-turn message went to its topic's turn only", [[red, a], [blue, b]].every(([m, t]) => by(m).length === 1 && by(m)[0].t === t && by(m)[0].now === 1), [by(red), by(blue)]);
    const log = (t) => fs.readFileSync(path.join(home, "runs", String(runs(kai, t, from)[0].id), "output.log"), "utf8");
    const codes = (t) => ["RED", "PLUM", "BLUE", "TEAL"].filter((c) => log(t).includes(`CODE-${c}`)).join();
    check("neither session saw anything of the other's", codes(a) === "RED,PLUM" && codes(b) === "BLUE,TEAL", [codes(a), codes(b)]);
    check("one turn each, nothing left over", runs(kai, a, from).length === 1 && runs(kai, b, from).length === 1 && !pending(kai, a) && !pending(kai, b), [runs(kai, a, from), runs(kai, b, from)]);
  });

  await part("stop", "stopping the turn in one topic", async () => {
    const from = await both("stop", "STOP-APPLE", "STOP-PEAR");
    await api("POST", `/groups/${g}/members/kai/stop?topic=${a}`);
    await until("the stop", () => runs(kai, a, from)[0]?.status === "stopped");
    check("the other topic's turn goes on", runs(kai, b, from)[0]?.status === "running", runs(kai, b, from));
    check("the stopped message is still pending", pending(kai, a) === 1, pending(kai, a));
    open("stop-a");
    open("stop-b");
    await once("STOP-PEAR", b);
    check("the stopped turn said nothing", said("STOP-APPLE").length === 0, said("STOP-APPLE"));
    await api("POST", `/groups/${g}/members/kai/retry?topic=${a}`);
    await once("STOP-APPLE", a);
  });

  await part("fail", "the engine dies in one topic", async () => {
    const from = await both("fail", "FAIL-APPLE", "FAIL-PEAR");
    await crash(kai, a, "fail-a");
    await until("the failure", () => runs(kai, a, from)[0]?.status === "failed");
    // one app-server runs every Codex thread: its end is the end of both turns
    const shared = engine === "codex";
    if (shared) await until("the other's failure", () => runs(kai, b, from)[0]?.status === "failed");
    else check("the other topic's turn goes on", runs(kai, b, from)[0]?.status === "running", runs(kai, b, from));
    check("the message is still pending", pending(kai, a) === 1, pending(kai, a));
    check("the lead hears of it in that topic", rows("SELECT topic_id t FROM messages WHERE kind = 'note' ORDER BY id DESC LIMIT 2").some((n) => n.t === a));
    open("fail-a");
    open("fail-b");
    if (shared) await api("POST", `/groups/${g}/members/kai/retry?topic=${b}`);
    await once("FAIL-PEAR", b);
    await api("POST", `/groups/${g}/members/kai/retry?topic=${a}`);
    await once("FAIL-APPLE", a);
  });

  await part("handover", "a newer daemon takes over during both turns", async () => {
    const from = await both("hand", "HAND-APPLE", "HAND-PEAR");
    const before = child;
    await api("POST", "/handover");
    if (engine === "agy") {
      // (an Antigravity turn cannot go on in another daemon: the old one waits for both to end)
      await sleep(1500);
      check("the old daemon waits for both turns", before.exitCode === null && rows("SELECT 1 FROM runs WHERE status = 'running' AND member_id = ?", kai).length === 2);
      open("hand-a");
      open("hand-b");
    }
    await gone(before);
    await start(NEW);
    // said while no daemon followed the turn, or right after: still that turn's
    if (engine !== "agy") await boss("@kai also: nothing more to do for this", a);
    open("hand-a");
    open("hand-b");
    await once("HAND-APPLE", a);
    await once("HAND-PEAR", b);
    const [x, y] = [runs(kai, a, from), runs(kai, b, from)];
    check("the same turns ended well, no second one", [x, y].every((r) => r.length === 1 && r[0].status === "ok"), [x, y]);
  });

  await part("crash", "the daemon and the engines go down during both turns", async () => {
    const from = await both("crash", "CRASH-APPLE", "CRASH-PEAR");
    child.kill("SIGKILL");
    await gone(child);
    if (engine === "claude") await Promise.all([crash(kai, a), crash(kai, b)]);
    else if (engine === "codex") await crash(kai, a);
    // (an Antigravity process ends with the daemon: its input closes)
    await start(NEW);
    const state = [a, b].map((t) => runs(kai, t, from)[0]?.status);
    check("both turns are marked as interrupted", state.every((s) => s === "failed"), state);
    check("both messages are pending, once", pending(kai, a) === 1 && pending(kai, b) === 1);
    open("crash-a");
    open("crash-b");
    await api("POST", `/groups/${g}/members/kai/retry`);
    await once("CRASH-APPLE", a);
    await once("CRASH-PEAR", b);
  });

  await part("cross", "the desk's lead and a topic's wake each other", async () => {
    await quiet();
    await boss(`${L} Run exactly this once, then end your turn: \`quattro say --topic ${a} "${L} PING. Post exactly PONG at the desk, once, with: quattro say --topic 0 PONG"\``);
    await until("the topic's lead to be told", () => said("PING").length);
    const ping = said("PING")[0];
    check("the desk wrote into the topic", ping.topic === a && ping.origin === 0, ping);
    await until("PONG", () => rows("SELECT id FROM messages WHERE sender = ? AND id > ? AND text = 'PONG'", f.leadName, ping.id).length);
    const pong = rows("SELECT id, COALESCE(topic_id, 0) topic, from_topic origin FROM messages WHERE sender = ? AND id > ? AND text = 'PONG'", f.leadName, ping.id);
    check("the topic's lead answered once, at the desk", pong.length === 1 && pong[0].topic === 0 && pong[0].origin === a, pong);
    await quiet();
    const read = rows("SELECT i.acked, i.run_id FROM inbox i WHERE i.member_id = ? AND i.message_id = ?", lead, pong[0].id)[0];
    check("the answer reached the desk's conversation", read?.acked === 1, read);
  });

  await part("file", "a desk message is filed by a turn that then dies", async () => {
    await quiet();
    const from = lastRun();
    const m = await boss(
      `${L} If you read this at the desk: first run \`quattro topic file N --in ${b}\` (N is this message's number), then run \`node gate.mjs file\` with Bash in the foreground, and post nothing. If you read this in topic #${b}: post exactly \`FILED-OK\` with \`quattro say\`, once, and nothing else.`,
    );
    await waiting("file");
    await crash(lead, 0);
    await until("the desk's turn to fail", () => runs(lead, 0, from)[0]?.status === "failed");
    open("file");
    check("the desk has nothing left of it", pending(lead, 0) === 0, pending(lead, 0));
    await api("POST", `/groups/${g}/members/${f.leadName}/retry`);
    await once("FILED-OK", b);
    check("one copy, one turn in the topic, none again at the desk", rows("SELECT id FROM messages WHERE forwarded_from = ?", m.id).length === 1 && runs(lead, b, from).length === 1 && runs(lead, 0, from).length === 1, [runs(lead, b, from), runs(lead, 0, from)]);
  });

  let asks = 0;
  await part("ask", "an open decision and an unrelated sentence", async () => {
    await quiet();
    const count = async () => (await api("GET", `/groups/${g}/asks`)).length;
    const before = await count();
    await boss(`${L} Run exactly this once, then end your turn: \`quattro ask "Blue or green for the button?"\``, a);
    await until("the decision", async () => (await count()) === before + 1);
    await quiet();
    await boss("By the way, lunch was nice today.", a);
    await quiet();
    asks = await count();
    check("the decision is still open", asks === before + 1, asks);
  });

  await part("switch", "off, on, off, and the daemon from before forum mode", async () => {
    await quiet();
    const open = async () => (await api("GET", `/groups/${g}/asks`)).map((x) => x.text);
    const was = await open();
    const forum = (on) => api("POST", `/groups/${g}/forum`, { on });
    await forum(false);
    const off = await open();
    await forum(true);
    const on = await open();
    await forum(false);
    const again = await open();
    check(`the open decisions stay the same (${was.length})`, was.length > 0 && [off, on, again].every((x) => JSON.stringify(x) === JSON.stringify(was)), [was, off, on, again]);
    await quiet();
    await kill();
    const version = execFileSync(OLD, ["--version"], { encoding: "utf8", env }).trim();
    await start(OLD, []);
    const old = await open();
    check(`the older daemon (${version}) opens the database with the same decisions`, JSON.stringify(old) === JSON.stringify(was), old);
    await boss("@kai Post exactly `OLD-OK` with `quattro say`, once.");
    await until("OLD-OK", () => said("OLD-OK").length);
    check("a member works on the older daemon", said("OLD-OK").length === 1);
    await quiet();
    await kill();
    await start(NEW);
    check("and the newer one opens it again", JSON.stringify(await open()) === JSON.stringify(was));
  });

  await part("plain", "a group without forum mode", async () => {
    [g, kai, lead] = [plain.id, plain.kai, plain.lead];
    const from = lastRun();
    await boss(hold("plain", "PLAIN-OK plus every CODE- word you were given"));
    await waiting("plain");
    await boss("@kai one more word: CODE-GOLD");
    open("plain");
    await until("PLAIN-OK", () => said("PLAIN-OK").length);
    await quiet();
    const s = said("PLAIN-OK");
    check("answered once, with the mid-turn message, in the chat", s.length === 1 && s[0].topic === 0 && /CODE-GOLD/.test(s[0].text), s);
    check("one turn, nothing left over", runs(kai, 0, from).length === 1 && !pending(kai, 0));
    check(
      "nothing of forum mode in it",
      !rows("SELECT 1 FROM sessions WHERE member_id IN (?, ?)", kai, lead).length &&
        !rows("SELECT 1 FROM messages WHERE group_id = ? AND (topic_id IS NOT NULL OR from_topic IS NOT NULL)", g).length &&
        !fs.existsSync(path.join(home, "members", String(kai), "topics")),
    );
  });

  // each member's sessions are removed from Claude Code with their group
  for (const id of [f.id, plain.id]) await api("DELETE", `/groups/${id}`);
  await sleep(8000);
}

/** Ends what the daemon started: every process whose command line names its home. */
function endAll() {
  const tag = path.basename(home);
  if (process.platform === "win32") {
    const ps = `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains('${tag}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { stdio: "ignore", timeout: 30_000 });
  } else spawnSync("pkill", ["-f", tag], { stdio: "ignore" });
}

try {
  await main();
} catch (e) {
  check("the run reached its end", false, e.stack);
}
release();
child?.kill("SIGKILL");
await sleep(1000);
endAll();
await sleep(1000);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
if (process.argv.includes("--keep") || failed) console.log(`kept: ${home}`);
else fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
process.exit(failed);
