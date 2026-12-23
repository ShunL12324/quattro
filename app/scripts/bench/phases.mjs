// Where the minutes of a run with Next went, from its database and Claude Code's transcripts. See README.md.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Every moment from `start` to `end` (ms) counts once; the parts add up to the whole. In minutes. */
export function phases(home, start, end, transcripts = path.join(os.homedir(), ".claude/projects")) {
  const file = fs.readdirSync(home).find((f) => /\.(db|sqlite3?)$/.test(f));
  if (!file) return null;
  const db = new DatabaseSync(path.join(home, file), { readOnly: true });
  if (!db.prepare("select 1 from sqlite_master where name = 'work'").get()) return null;
  const works = db.prepare("select w.id, w.closed_at, c.created_at from work w join comment c on c.id = w.id").all();
  const turns = db
    .prepare("select t.started_at, t.ended_at, t.work, s.engine_ref from turn t join session s on s.id = t.session")
    .all();
  db.close();
  if (!works.length) return null;
  const answers = responses(transcripts, new Set(turns.map((t) => t.engine_ref)));
  const runs = turns
    .filter((t) => t.work !== null)
    .map((t) => {
      const to = t.ended_at ?? end;
      const first = (answers.get(t.engine_ref) ?? []).find((at) => at >= t.started_at && at <= to);
      return { from: t.started_at, first: first ?? to, to };
    });
  const split = Math.min(...works.map((w) => w.created_at));
  const closed = Math.max(...works.map((w) => w.closed_at ?? end));
  const cuts = [...new Set([start, end, split, closed, ...runs.flatMap((r) => [r.from, r.first, r.to])])]
    .filter((t) => t >= start && t <= end)
    .sort((a, b) => a - b);
  const sum = { split: 0, open: 0, work: 0, merge: 0, wrap: 0 };
  cuts.slice(1).forEach((to, i) => {
    const at = (cuts[i] + to) / 2;
    const now = runs.filter((r) => at > r.from && at < r.to);
    const part =
      at < split
        ? "split"
        : now.some((r) => at > r.first)
          ? "work"
          : now.length
            ? "open"
            : at < closed
              ? "merge"
              : "wrap";
    sum[part] += to - cuts[i];
  });
  const minutes = (ms) => +(ms / 60_000).toFixed(2);
  const total = (f) => runs.reduce((a, r) => a + f(r), 0);
  return {
    pieces: works.length,
    ...Object.fromEntries(Object.entries(sum).map(([k, v]) => [k, minutes(v)])),
    // work of all owners together, over the time any of them worked: how much really went side by side
    sideBySide: sum.work ? +(total((r) => r.to - r.first) / sum.work).toFixed(2) : 0,
    secondsToFirstAnswer: runs.map((r) => Math.round((r.first - r.from) / 1000)),
  };
}

/** When each session's model answered, in order. */
function responses(all, sessions) {
  const found = new Map();
  for (const d of fs.readdirSync(all))
    for (const s of sessions) {
      const file = path.join(all, d, `${s}.jsonl`);
      if (!s || found.has(s) || !fs.existsSync(file)) continue;
      const times = fs
        .readFileSync(file, "utf8")
        .split("\n")
        .filter((l) => l.includes('"assistant"'))
        .map((l) => JSON.parse(l))
        .filter((v) => v.type === "assistant")
        .map((v) => Date.parse(v.timestamp));
      found.set(
        s,
        times.sort((a, b) => a - b),
      );
    }
  return found;
}
