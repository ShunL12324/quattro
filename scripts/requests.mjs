// How long the daemon's everyday requests take on a large made-up database, and how long posting a
// message takes while they run. A throwaway daemon with its own home and port.
//
//   node scripts/requests.mjs PATH-TO-QUATTRO [PATH-TO-ANOTHER ...]
//
// Each binary gets the same data: 7 projects, 6,500 turns, 12,400 messages and 1,070 cards. No member runs: they
// are all set to error, which waits for a retry.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(QUATTRO_|CLAUDE|CODEX_|AGY_)/i.test(k)));
const sleep = (ms) =>
  new Promise((r) => {
    setTimeout(r, ms);
  });
const text = (n, seed) => `Invented ${seed}. `.repeat(Math.ceil(n / 14)).slice(0, n);

function fill(file) {
  const db = new DatabaseSync(file);
  const at = (n) => new Date(Date.UTC(2026, 10, 1) + n * 400_000).toISOString().replace("Z", "+00:00");
  const share = [0.2, 0.36, 0.08, 0.2, 0.02, 0.13, 0.01];
  const people = [4, 12, 2, 10, 2, 7, 1];
  db.exec("BEGIN");
  const group = db.prepare("INSERT INTO groups (id, name, cwd, created_at) VALUES (?, ?, ?, ?)");
  const member = db.prepare("INSERT INTO members (id, group_id, name, engine, is_lead, status, instructions, created_at) VALUES (?, ?, ?, 'claude', ?, 'error', ?, ?)");
  const run = db.prepare("INSERT INTO runs (group_id, member_id, member, engine, started_at, ended_at, status, log_path, steps, tokens, context, card_id, recent) VALUES (?, ?, ?, 'claude', ?, ?, 'ok', 'x', 9, ?, '{\"used\":90000,\"size\":null}', ?, ?)");
  const message = db.prepare("INSERT INTO messages (group_id, sender, text, mentions, kind, ask, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const card = db.prepare("INSERT INTO cards (group_id, title, body, status, assignee, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'm0', 'lead', ?, ?)");
  let id = 0;
  const all = share.map((s, g) => {
    group.run(g + 1, `p${g}`, path.dirname(file), at(0));
    return Array.from({ length: people[g] }, (_, i) => {
      member.run(++id, g + 1, i ? `m${i}` : "lead", i ? 0 : 1, text(900, "role"), at(0));
      return { id, name: i ? `m${i}` : "lead" };
    });
  });
  // the projects' rows lie between each other's, as they do when all are used at once
  const pick = (n) => {
    let x = ((n * 7919) % 1000) / 1000;
    return Math.max(0, share.findIndex((s) => (x -= s) < 0));
  };
  for (let n = 0; n < 1070; n++) card.run(pick(n) + 1, text(60, n), text(1080, n), n % 100 ? "done" : "todo", at(n), at(n));
  for (let n = 0; n < 6500; n++) {
    const g = pick(n);
    const m = all[g][n % all[g].length];
    const tokens = JSON.stringify({ input: n % 900, cache_read: n * 700, cache_write: n * 9, output: n % 4000 });
    run.run(g + 1, m.id, m.name, at(n), at(n + 1), tokens, n % 5 ? null : 1 + (n % 1070), JSON.stringify([{ kind: "command", detail: text(420, n) }]));
  }
  for (let n = 0; n < 12400; n++) {
    const g = pick(n);
    const boss = n % 9 === 0;
    const ask = n % 90 === 1;
    message.run(g + 1, boss ? "boss" : ask ? "lead" : all[g][n % all[g].length].name, text(700, n), boss ? "[]" : '["boss"]', ask ? "ask" : "chat", ask ? '{"prompt":"?","options":[]}' : null, at(n / 2));
  }
  db.exec("COMMIT");
  db.close();
}

export async function measure(bin) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "quattro-requests-"));
  const port = await new Promise((ok) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => ok(p));
    });
  });
  let child;
  let spawnErr;
  const api = async (p, body) => {
    const t = performance.now();
    const r = await fetch(`http://127.0.0.1:${port}/api${p}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Bearer ${fs.readFileSync(path.join(home, "token"), "utf8").trim()}`, "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const got = await r.text();
    if (!r.ok) throw new Error(`${p}: ${got}`);
    return { ms: performance.now() - t, bytes: got.length };
  };
  const start = async () => {
    spawnErr = null;
    child = undefined;
    child = spawn(bin, ["daemon", "--port", String(port)], { env: { ...env, QUATTRO_HOME: home }, stdio: "ignore" });
    child.on("error", (err) => {
      spawnErr = err;
    });
    for (let i = 0; ; i++) {
      if (spawnErr) throw new Error(`the daemon failed to start: ${spawnErr.message}`);
      if (await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false)) return;
      if (spawnErr) throw new Error(`the daemon failed to start: ${spawnErr.message}`);
      if (i > 100 || child.exitCode !== null) throw new Error("the daemon did not start");
      await sleep(100);
    }
  };
  const stop = async () => {
    if (!child || !child.pid || spawnErr || child.exitCode !== null || child.signalCode !== null) return;
    try {
      child.kill("SIGKILL");
    } catch {
      return;
    }
    for (let i = 0; i < 100 && child.exitCode === null && child.signalCode === null; i++) await sleep(50);
  };
  try {
    await start();
    await stop();
    fill(path.join(home, "quattro.db"));
    const t = performance.now();
    await start();
    const row = { "start on the data": { median: Math.round(performance.now() - t) } };
    await sleep(1000);
    const note = (name, list) => {
      const ms = list.map((x) => x.ms).sort((a, b) => a - b);
      const at = (q) => Number(ms[Math.floor((ms.length - 1) * q)].toFixed(1));
      row[name] = { median: at(0.5), worst: at(1), KB: Math.round(list[0].bytes / 1024) };
    };
    const reads = ["/groups", "/groups/2", "/groups/2?light=true", "/groups/2/cards", "/groups/2/members", "/groups/2/messages?limit=50", "/groups/2/asks", "/groups/2?conversation=true&light=true"];
    for (const p of reads) {
      const list = [];
      for (let i = 0; i < 15; i++) list.push(await api(p));
      note(p, list);
    }
    const say = () => api("/groups/2/messages", { sender: "m1", text: "Invented." });
    const alone = [];
    for (let i = 0; i < 30; i++) alone.push(await say());
    note("post, alone", alone);
    // a window opening the project again and again meanwhile
    let on = true;
    const open = (async () => {
      // eslint-disable-next-line no-unmodified-loop-condition -- on is cleared by the outer loop while open awaits api()
      while (on) await Promise.all(["/groups/2?conversation=true&light=true", "/groups/2/members", "/groups"].map((p) => api(p)));
    })();
    const meanwhile = [];
    for (let i = 0; i < 60; i++) {
      meanwhile.push(await say());
      await sleep(7);
    }
    on = false;
    await open;
    note("post, while they run", meanwhile);
    console.log(`\n${bin}`);
    console.table(row);
  } finally {
    await stop();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}
const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();

if (isMain) {
  for (const bin of process.argv.slice(2)) await measure(path.resolve(bin));
}
