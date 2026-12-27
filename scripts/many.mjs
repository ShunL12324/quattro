// Many members at work at once, with made-up Claude Code sessions: what the daemon does with the
// real ones (its own `claude --bg`, status files, transcripts, inboxes, hooks), without a model or
// their memory. Own home and port, never the installed daemon.
//
//   cargo build --release -p quattro
//   node scripts/many.mjs PATH-TO-QUATTRO [--members 40] [--seconds 45] [--windows 2] [--places 64]
//
// Members sit in projects of ten; each turn is a step every two seconds or so for 10 to 25 seconds, says
// something to a teammate and ends. Meanwhile the boss posts, and windows open projects and read the
// events. `--places`: the most turns at once, to see
// members wait. At the end: how long requests took, and whether every message reached whom it woke, once.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const SELF = path.resolve(import.meta.filename);
const sleep = (ms) =>
  new Promise((r) => {
    setTimeout(r, ms);
  });

/** Single pass/fail verdict shared between the summary line and the process exit code. */
export function manyPassed({ lost, failed, leftOpen }) {
  return !lost && !failed && !leftOpen;
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();

// ---------------------------------------------------------------- `claude`, as the daemon starts it
if (isMain && process.argv[2] === "--as-claude") {
  const [, , , pipe, ...args] = process.argv;
  const c = net.connect(pipe, () => c.write(`${JSON.stringify(args)}\n`));
  c.on("data", (d) => process.stdout.write(d));
} else if (isMain) await main();

async function main() {
  const arg = (name, or) => {
    const i = process.argv.indexOf(`--${name}`);
    return i < 0 ? or : Number(process.argv[i + 1]);
  };
  const [MEMBERS, SECONDS, WINDOWS, PLACES] = [arg("members", 40), arg("seconds", 45), arg("windows", 2), arg("places", 64)];
  const bin = path.resolve(process.argv[2]);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "quattro-many-"));
  const config = path.join(home, "claude");
  const [sessionsDir, projects] = [path.join(config, "sessions"), path.join(config, "projects", "p")];
  for (const d of [sessionsDir, projects]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(config, ".claude.json"), "{}");
  const id = randomUUID().slice(0, 8);
  const at = (name) => (process.platform === "win32" ? `\\\\.\\pipe\\quattro-many-${id}-${name}` : path.join(home, `${name}.sock`));
  const pipe = at("cli");
  fs.writeFileSync(
    path.join(home, "engines.json"),
    JSON.stringify({ claude: { program: process.execPath, args: [SELF, "--as-claude", pipe], args_first: true, env: { CLAUDE_CONFIG_DIR: config } } }),
  );

  // -------------------------------------------------------------- the sessions
  let api;
  let say;
  let ending = false;
  const sessions = new Map();
  const heard = []; // [member id, text], every message a session was given
  let turns = 0;
  const textOf = (t) => {
    const file = /Read all of (.+) first \(in parts/.exec(t)?.[1];
    return file ? fs.readFileSync(file, "utf8") : t;
  };
  class Session {
    constructor(sid, args) {
      const settings = JSON.parse(fs.readFileSync(args[args.indexOf("--settings") + 1], "utf8"));
      Object.assign(this, { sid, env: settings.env, hook: settings.hooks.Stop[0].hooks[0], n: sessions.size + 1, inbox: [] });
      this.member = Number(new URL(this.hook.url).searchParams.get("member"));
      sessions.set(sid, this);
    }
    status(status) {
      const file = path.join(sessionsDir, `${900000 + this.n}.json`);
      fs.writeFileSync(file, JSON.stringify({ sessionId: this.sid, pid: process.pid, status, messagingSocketPath: at("inbox") }));
    }
    line(type, content, more = {}) {
      const message = { role: type, content, id: randomUUID(), ...more };
      if (type === "assistant") message.usage = { input_tokens: 5, cache_read_input_tokens: 90_000, cache_creation_input_tokens: 900, output_tokens: 300 };
      fs.appendFileSync(path.join(projects, `${this.sid}.jsonl`), `${JSON.stringify({ type, sessionId: this.sid, timestamp: new Date().toISOString(), message })}\n`);
    }
    report(name) {
      return fetch(this.hook.url, { method: "POST", headers: this.hook.headers, body: JSON.stringify({ session_id: this.sid, hook_event_name: name }) }).catch(() => {});
    }
    take(text) {
      heard.push([this.member, textOf(text)]);
      if (this.working) return this.inbox.push(text);
      this.working = true;
      this.turn(text).catch((e) => console.log("fake session:", e.message));
    }
    async turn(text) {
      this.status("busy");
      await this.report("UserPromptSubmit");
      this.line("user", text);
      const steps = 5 + Math.floor(Math.random() * 8);
      // eslint-disable-next-line no-unmodified-loop-condition -- ending is set by main() while turn() awaits sleep()
      for (let i = 0; i < steps && !ending; i++) {
        await sleep(1000 + Math.random() * 2000);
        const tool = randomUUID();
        for (const t of this.inbox.splice(0)) this.line("user", t);
        this.line("assistant", [{ type: "text", text: "Looking at the next part." }, { type: "tool_use", id: tool, name: "Bash", input: { command: `echo ${"step ".repeat(20)}${i}` } }]);
        await sleep(300);
        this.line("user", [{ type: "tool_result", tool_use_id: tool, content: "ok ".repeat(300) }]);
      }
      if (!ending) await say(this.env.QUATTRO_GROUP, this.env.QUATTRO_MEMBER);
      for (const t of this.inbox.splice(0)) this.line("user", t);
      this.line("assistant", [{ type: "text", text: "Done." }], { stop_reason: "end_turn" });
      this.working = false;
      this.status("idle");
      turns++;
      await this.report("Stop");
    }
  }
  const server = (name, f) =>
    new Promise((ok) => {
      const s = net.createServer((c) => {
        let got = "";
        // (a command waits for its answer; the inbox is written to and closed)
        c.on("data", (d) => {
          got += d;
          if (name === "cli" && got.endsWith("\n")) c.end(f(got));
        });
        c.on("end", () => name === "inbox" && f(got));
        c.on("error", () => {});
      });
      s.listen(at(name), () => ok(s));
    });
  let servers = [];
  let child;
  let db;
  const stop = new AbortController();
  let windows = [];
  let ok;

  try {
    servers = [
      await server("cli", (got) => {
        const args = JSON.parse(got);
        if (args[0] !== "--bg") return "ok\n";
        const resumed = args.indexOf("--resume");
        const sid = resumed < 0 ? randomUUID() : args[resumed + 1];
        const s = sessions.get(sid) ?? new Session(sid, args);
        s.status("busy");
        s.take(args[args.indexOf("--") + 1]);
        return `backgrounded · ${sid.slice(0, 8)} · x\n`;
      }),
      await server("inbox", (got) => {
        for (const l of got.split("\n").filter(Boolean).map((x) => JSON.parse(x))) if (l.type === "user") sessions.get(l.session_id).take(l.message.content);
      }),
    ];

    // -------------------------------------------------------------- the daemon
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(QUATTRO_|CLAUDE|ANTHROPIC|CODEX_|AGY_)/i.test(k)));
    const port = await new Promise((okPort) => {
      const s = net.createServer().listen(0, "127.0.0.1", () => {
        const p = s.address().port;
        s.close(() => okPort(p));
      });
    });
    const errLogPath = path.join(home, "daemon.err");
    const errLog = fs.openSync(errLogPath, "w");
    let spawnErr = null;
    try {
      child = spawn(bin, ["daemon", "--port", String(port), "--max-running", String(PLACES)], {
        env: { ...env, QUATTRO_HOME: home },
        stdio: ["ignore", "ignore", errLog],
      });
    } finally {
      fs.closeSync(errLog);
    }
    child.on("error", (err) => {
      spawnErr = err;
    });
    const base = `http://127.0.0.1:${port}/api`;
    const deadline = Date.now() + 30_000;
    const errTail = () => (fs.existsSync(errLogPath) ? fs.readFileSync(errLogPath, "utf8").trim().slice(-500) : "");
    while (!(await fetch(`${base}/health`).then((r) => r.ok, () => false))) {
      if (spawnErr) throw new Error(`daemon failed to start: ${spawnErr.message}`);
      if (child.exitCode !== null || child.signalCode !== null) {
        const detail = errTail();
        throw new Error(`daemon exited before ready (code ${child.exitCode}, signal ${child.signalCode})${detail ? `: ${detail}` : ""}`);
      }
      if (Date.now() >= deadline) {
        const detail = errTail();
        throw new Error(`daemon did not become healthy within 30s${detail ? `: ${detail}` : ""}`);
      }
      await sleep(100);
    }
    const headers = { authorization: `Bearer ${fs.readFileSync(path.join(home, "token"), "utf8").trim()}`, "content-type": "application/json" };
    const took = {};
    api = async (method, p, body, name) => {
      const t = performance.now();
      const r = await fetch(base + p, { method, headers, body: body && JSON.stringify(body) });
      const got = await r.text();
      if (name) (took[name] ??= []).push(performance.now() - t);
      if (!r.ok) throw new Error(`${p}: ${got}`);
      return got ? JSON.parse(got) : null;
    };

    // -------------------------------------------------------------- the people
    const repo = path.join(home, "work");
    fs.mkdirSync(repo);
    for (const a of [["init", "-q"], ["-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-qm", "x", "--allow-empty"]]) execFileSync("git", ["-C", repo, ...a]);
    const groups = [];
    const sent = []; // [message id, marker]
    let marker = 0;
    say = async (group, sender) => {
      const g = groups.find((x) => x.id === Number(group));
      const to = g.names.filter((n) => n !== sender)[Math.floor(Math.random() * (g.names.length - 1))];
      const mark = `mark-${++marker}-`;
      const m = await api("POST", `/groups/${g.id}/messages`, { sender, text: `@${to} ${mark} ${"some words about the work ".repeat(8)}` }, sender ? "a member posts" : "the boss posts");
      sent.push([m.id, mark]);
    };
    const claude = { engine: "claude" };
    for (let left = MEMBERS; left > 0; left -= 10) {
      const g = await api("POST", "/groups", { name: `p${groups.length}`, cwd: repo, lead: claude });
      const names = ["lead"];
      for (let i = 1; i < Math.min(10, left); i++) names.push((await api("POST", `/groups/${g.id}/members`, { name: `m${i}`, ...claude })).name);
      groups.push({ id: g.id, names });
    }

    // -------------------------------------------------------------- the windows
    let [events, bytes, behind] = [0, 0, 0];
    windows = Array.from({ length: WINDOWS }, async () => {
      const r = await fetch(`${base}/events?threads=true`, { headers, signal: stop.signal });
      for await (const c of r.body) {
        const text = Buffer.from(c).toString();
        bytes += c.length;
        events += text.split("\ndata:").length - 1 + (text.startsWith("data:") ? 1 : 0);
        behind += text.split("resync").length - 1;
      }
    }).map((p) => p.catch(() => {}));

    // -------------------------------------------------------------- the run
    const cpu = () => {
      try {
        return process.platform === "win32"
          ? Number(execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Process -Id ${child.pid}).TotalProcessorTime.TotalSeconds.ToString([cultureinfo]::InvariantCulture)`], { encoding: "utf8" }))
          : NaN;
      } catch {
        return NaN;
      }
    };
    const all = groups.flatMap((g) => g.names.map((n) => [g, n]));
    for (const [g, n] of all) {
      const mark = `mark-${++marker}-`;
      const m = await api("POST", `/groups/${g.id}/messages`, { text: `@${n} ${mark} begin` });
      sent.push([m.id, mark]);
    }
    const t0 = Date.now();
    while (sessions.size < all.length && Date.now() - t0 < 60_000) await sleep(200);
    console.log(`${bin}\n${sessions.size} of ${all.length} members at work after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    for (const k in took) delete took[k];
    [events, bytes] = [0, 0];
    const [c0, begun] = [cpu(), Date.now()];
    const atWork = [];
    db = new DatabaseSync(path.join(home, "quattro.db"), { readOnly: true });
    const one = (sql) => Object.values(db.prepare(sql).get())[0];
    const waited = { memory: 0, place: 0 }; // the most members at once that waited for a place
    let k = 0;
    while (Date.now() - begun < SECONDS * 1000) {
      const g = groups[k++ % groups.length];
      await say(g.id);
      await api("GET", `/groups/${g.id}?conversation=true&light=true`, null, "a window opens a project");
      await api("GET", "/groups", null, "the list of projects");
      await api("GET", `/groups/${g.id}/changes`, null, "its changes");
      await api("GET", "/health", null, "nothing asked (health)");
      atWork.push([...sessions.values()].filter((s) => s.working).length);
      for (const kind in waited) waited[kind] = Math.max(waited[kind], one(`SELECT COUNT(*) FROM members WHERE json_extract(waiting, '$.kind') = '${kind}'`));
      await sleep(400);
    }
    const seconds = (Date.now() - begun) / 1000;
    const cores = (cpu() - c0) / seconds;
    const rate = [events / WINDOWS / seconds, bytes / WINDOWS / seconds / 1024];
    ending = true;
    const open = () => one("SELECT COUNT(*) FROM inbox WHERE acked = 0") + one("SELECT COUNT(*) FROM runs WHERE status = 'running'");
    for (let i = 0; i < 300 && open(); i++) await sleep(200);

    // -------------------------------------------------------------- what came of it
    const row = {};
    for (const [name, list] of Object.entries(took)) {
      list.sort((a, b) => a - b);
      const q = (x) => Number(list[Math.floor((list.length - 1) * x)].toFixed(1));
      row[name] = { times: list.length, median: q(0.5), "95 of 100": q(0.95), worst: q(1) };
    }
    console.table(row);
    atWork.sort((a, b) => a - b);
    console.log(`at work: ${atWork[atWork.length >> 1]} (median), ${atWork.at(-1)} at most; waited for a place at once: ${waited.memory} (memory), ${waited.place} (limit); daemon: ${cores.toFixed(2)} cores; each window: ${rate[0].toFixed(0)} events/s, ${rate[1].toFixed(0)} KB/s; fell behind ${behind} times`);
    const byMessage = new Map(sent);
    const due = db.prepare("SELECT message_id, member_id FROM inbox").all();
    const count = ({ message_id, member_id }) => heard.filter(([m, t]) => m === member_id && t.includes(byMessage.get(message_id) ?? "\0")).length;
    const marked = due.filter((d) => byMessage.has(d.message_id));
    const lost = marked.filter((d) => count(d) === 0);
    const failed = one("SELECT COUNT(*) FROM runs WHERE status NOT IN ('ok')");
    const leftOpen = open();
    ok = manyPassed({ lost: lost.length, failed, leftOpen });
    console.log(`${ok ? "PASS" : "FAIL"}  ${marked.length} messages to members, ${lost.length} lost; ${turns} turns, ${failed} not ended well; ${leftOpen} left open`);
    if (failed) console.log(db.prepare("SELECT status, error, COUNT(*) n FROM runs WHERE status != 'ok' GROUP BY 1, 2").all());
  } finally {
    ending = true;
    db?.close();
    stop.abort();
    if (child && child.exitCode === null && child.signalCode === null && child.pid) {
      child.kill("SIGKILL");
    }
    await Promise.all(windows);
    servers.forEach((s) => s.close());
    await sleep(500);
    if (process.argv.includes("--keep")) console.log(`kept: ${home}`);
    else fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
  process.exit(ok ? 0 : 1);
}
