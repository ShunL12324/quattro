import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";

import { phases } from "./phases.mjs";

it("counts every minute once", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "phases-"));
  const m = 60_000;
  const db = new DatabaseSync(path.join(dir, "x.db"));
  db.exec(`create table comment (id, created_at); create table work (id, closed_at);
    create table session (id, engine_ref); create table turn (session, started_at, ended_at, work);
    insert into comment values (1, ${m}), (2, ${m}); insert into work values (1, ${7 * m}), (2, ${8 * m});
    insert into session values (1, 'mod'), (2, 'a'), (3, 'b');
    insert into turn values (1, 0, ${m}, null), (2, ${m}, ${5 * m}, 1), (3, ${m}, ${6 * m}, 2), (1, ${6 * m}, ${9 * m}, null);`);
  db.close();
  fs.mkdirSync(path.join(dir, "p"));
  const line = (at) => JSON.stringify({ type: "assistant", timestamp: new Date(at).toISOString() });
  for (const s of ["a", "b"])
    fs.writeFileSync(path.join(dir, "p", `${s}.jsonl`), [line(2 * m), line(3 * m)].join("\n"));
  const all = phases(dir, 0, 9 * m, dir);
  expect(all).toEqual({
    pieces: 2,
    split: 1,
    open: 1,
    work: 4,
    merge: 2,
    wrap: 1,
    sideBySide: 1.75,
    secondsToFirstAnswer: [60, 60],
  });
  fs.rmSync(dir, { recursive: true });
});
