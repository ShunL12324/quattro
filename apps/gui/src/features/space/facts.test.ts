import { expect, test } from "vitest";

import type { Member } from "../../lib/api";
import { type Facts, factsOf, factsReader, nowReader, type Track } from "./facts";
import { branches, many, quiet, type Scene, SCENES, small } from "./scenes";

const facts = ({ read, project, forms }: Scene) => factsOf(read, project, forms, null);
const track = (f: Facts, id: number) => f.tracks.find((t) => t.id === id)!;
const task = (t: Track, id: number) => t.tasks.find((x) => x.id === id)!;
const who = (t: Track, name: string) => t.people.find((p) => p.name === name);

test("in every scene numbers and stones agree, and nobody stands on a finished one or one that is not there", () => {
  for (const s of Object.values(SCENES))
    for (const t of facts(s).tracks) {
      expect([t.done, t.total]).toEqual([t.tasks.filter((x) => x.is === "done").length, t.tasks.length]);
      expect(t.total).toBe(s.read.groups.find((g) => g.id === t.id)!.work!.steps.total);
      for (const p of t.people) if (p.at !== null) expect(task(t, p.at).is).not.toBe("done");
      for (const x of t.tasks)
        if (x.is === "run") expect(t.people.some((p) => p.at === x.id && p.does === "work")).toBe(true);
    }
});

test("many threads: what needs the boss first, then what is stuck, then the work", () => {
  const f = facts(many);
  expect(f.tracks.map((t) => [t.id, t.level])).toEqual([
    [3, "boss"],
    [8, "stuck"],
    [4, "stuck"],
    [7, "work"],
    [5, "work"],
    [2, "work"],
    [11, "rest"],
    [10, "rest"],
    [9, "rest"],
    [6, "rest"],
  ]);
  expect(track(f, 3).held).toMatchObject({
    ...{ kind: "ask", who: "omar", task: 33, more: 0 },
    text: "May a storm warning ring at night, also when the phone is silent?",
  });
  expect(track(f, 4).held).toMatchObject({ kind: "stuck", who: "ravi", task: 42 });
  expect(task(track(f, 4), 42).why).toMatch(/^The bank's test account is locked/);
  expect(track(f, 8).held).toMatchObject({ kind: "failed", text: "The connection to the engine was lost" });
  expect(track(f, 6).waits).toEqual([{ id: 2, name: "Rain map that moves with the clouds" }]);
  expect(task(track(f, 5), 54).is).toBe("handed");
  expect(f.home?.people.map((p) => p.name)).toEqual(["ada", "milo"]);
});

test("somebody at work in two threads stands in both; who waits stands at their own task", () => {
  const f = facts(many);
  expect([who(track(f, 4), "clara")?.at, who(track(f, 7), "clara")?.at]).toEqual([43, 73]);
  expect(who(track(f, 2), "yuki")).toMatchObject({ does: "wait", at: 26 });
});

test("branches stay apart and meet again", () => {
  const [t] = facts(branches).tracks;
  expect([t.done, t.total]).toEqual([17, 34]);
  expect(t.people.map((p) => p.at)).toEqual([215, 224, 233, 242, 251]);
  expect(task(t, 270)).toMatchObject({ is: "later", after: [215, 225, 235, 245, 255], rank: 8 });
});

test("an owner without a task, a task with parts, a dropped one, a thread without tasks", () => {
  const f = facts(small);
  const t = track(f, 2);
  expect(who(t, "ada")).toMatchObject({ does: "work", at: null });
  expect(t.tasks.map((x) => [x.id, x.is])).toEqual([
    [21, "done"],
    [23, "run"],
    [24, "next"],
    [26, "later"],
  ]);
  expect(task(t, 23)).toMatchObject({ after: [21], part: "The calendar" });
  expect(task(t, 26).after).toEqual([23, 24]);
  expect(track(f, 3)).toMatchObject({ total: 0, held: null, level: "work" });
});

test("nothing going on: no people, nothing held up", () => {
  const f = facts(quiet);
  expect(f.tracks.every((t) => t.level === "rest" && !t.held && !t.people.length)).toBe(true);
});

test("a step of somebody changes their words and no fact; one thread's change leaves the other tracks as they are", () => {
  const { read, project, forms } = many;
  const reader = factsReader(project, forms, null);
  const first = reader(read);
  expect(reader(read)).toBe(first);
  const words = nowReader(first, (kind) => kind);
  expect(words(read)["2:nora"].words).toBe("edit clouds.ts");
  const step = (m: Member): Member =>
    m.name === "nora" ? { ...m, action: { kind: "run", target: "cargo build" } } : m;
  const next = { ...read, members: { ...read.members, 2: read.members[2].map(step) } };
  expect(reader(next)).toBe(first);
  expect(words(next)["2:nora"].words).toBe("run cargo");

  const cards = { ...read.cards, 9: read.cards[9].slice(0, 2) };
  const second = reader({ ...next, cards });
  expect(second).not.toBe(first);
  for (const t of second.tracks) expect(t === track(first, t.id)).toBe(t.id !== 9);
});
