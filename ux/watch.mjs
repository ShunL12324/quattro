// Watches a running round: prints one line whenever a tester's state changes (groups, messages,
// pending decisions, members at work), when its report lands, or when its daemon stops answering.
// Exits when every tester has reported.   node ux/watch.mjs <round> [intervalSeconds]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const round = String(process.argv[2] ?? "").padStart(2, "0");
const every = Number(process.argv[3] ?? 60) * 1000;
const env = JSON.parse(fs.readFileSync(path.join(os.tmpdir(), "quattro-ux", `r${round}`, "env.json"), "utf8"));
const reports = path.join(ROOT, "ux", "rounds", round);
const last = {};
const done = new Set();

async function get(t, p) {
  const res = await fetch(`http://127.0.0.1:${t.port}${p}`, {
    headers: { authorization: `Bearer ${t.token}` },
    signal: AbortSignal.timeout(5000),
  });
  return res.json();
}

async function tick() {
  for (const t of env.testers) {
    if (done.has(t.id)) continue;
    const report = path.join(reports, `${t.id}.md`);
    if (fs.existsSync(report)) {
      const text = fs.readFileSync(report, "utf8");
      const exit = text.match(/exit (\S+) -->/)?.[1];
      const problems = (text.match(/严重度/g) || []).length;
      console.log(`${t.id} 交报告 exit=${exit} 问题数=${problems}${text.length < 400 ? " ⚠ 报告几乎为空" : ""}`);
      done.add(t.id);
      continue;
    }
    let state;
    try {
      const groups = await get(t, "/api/groups");
      let working = 0;
      for (const g of groups) working += (await get(t, `/api/groups/${g.id}`)).members.filter((m) => m.status === "working").length;
      const msgs = groups.reduce((n, g) => Math.max(n, g.last_message_id ?? 0), 0);
      const waiting = groups.reduce((n, g) => n + (g.waiting ?? 0), 0);
      state = `${groups.length} 群 · 消息#${msgs} · 待决定 ${waiting} · 干活中 ${working}`;
    } catch {
      state = "⚠ daemon 无响应";
    }
    if (state !== last[t.id]) {
      console.log(`${t.id} ${state}`);
      last[t.id] = state;
    }
  }
  if (done.size === env.testers.length) {
    console.log(`round ${round}: 全部 ${done.size} 份报告已交`);
    process.exit(0);
  }
}

await tick();
setInterval(tick, every);
