import { beforeAll, expect, test } from "vitest";

import { initI18n } from "../../i18n";
import type { Card, Member } from "../../lib/api";
import { type Model, modelOf, modelReader, nowReader, type Read, type Zone } from "./model";
import { branches, many, quiet, type Scene, SCENES, shop, small } from "./scenes";

beforeAll(() => initI18n("en"));

const model = ({ read, project, forms }: Scene) => modelOf(read, project, forms, null);
const zone = (m: Model, id: number) => m.zones.find((z) => z.id === id)!;
const job = (z: Zone, id: number) => z.steps.find((x) => x.id === id)!;
/** How many questions wait for the boss: not every one has a place of its own (those of the Main thread have none). */
const asksOf = ({ steps, held }: Zone) => {
  const asks = steps.filter((x) => x.state === "ask").length;
  return held?.is === "ask" ? Math.max(asks, held.more + 1) : asks;
};
const at = (z: Zone, name: string) => z.people.find((p) => p.one.name === name);

test("in every scene numbers and tasks agree, and nobody stands at a finished one or one that is not there", () => {
  for (const s of Object.values(SCENES))
    for (const z of model(s).zones) {
      expect([z.done, z.total]).toEqual([z.steps.filter((x) => x.state === "done").length, z.steps.length]);
      const { work } = s.read.groups.find((g) => g.id === z.id)!;
      if (work) expect([z.done, z.total]).toEqual([work.steps.done, work.steps.total]);
      for (const p of z.people) if (p.at !== null) expect(job(z, p.at).state).not.toBe("done");
      for (const x of z.steps)
        if (x.state === "run") expect(z.people.some((p) => p.at === x.id && p.one.does === "work")).toBe(!x.idle);
    }
});

test("many threads: what needs the boss first, then what is stuck, then the work", () => {
  const m = model(many);
  expect(m.zones.map((z) => [z.id, z.held?.is])).toEqual([
    [3, "ask"],
    [8, "failed"],
    [4, "bad"],
    [7, undefined],
    [5, undefined],
    [2, undefined],
    [1, undefined],
    [10, undefined],
    [9, undefined],
    [6, "waits"],
  ]);
  const night = "May a storm warning ring at night, also when the phone is silent?";
  expect(zone(m, 3).held).toMatchObject({ who: "omar", at: 33, more: 0, says: night });
  expect(job(zone(m, 3), 33)).toMatchObject({ state: "ask", says: night });
  expect(zone(m, 4).held).toMatchObject({ who: "ravi", at: 42 });
  expect(job(zone(m, 4), 42).says).toMatch(/^The bank's test account is locked/);
  expect(zone(m, 8).held).toMatchObject({ who: "tomas", at: 82, says: "The connection to the engine was lost" });
  expect(zone(m, 6).held?.says).toBe("Rain map that moves with the clouds");
  expect(job(zone(m, 5), 54).state).toBe("handed");
  expect(zone(m, 1).people.map((p) => p.one.name)).toEqual(["ada", "milo"]);
});

test("somebody at work in two threads is in both; who waits stands at their own task", () => {
  const m = model(many);
  expect([at(zone(m, 4), "clara")?.at, at(zone(m, 7), "clara")?.at]).toEqual([43, 73]);
  expect(at(zone(m, 2), "yuki")).toMatchObject({ one: { does: "wait" }, at: 26 });
});

test("branches stay apart and meet again", () => {
  const [z] = model(branches).zones;
  expect([z.done, z.total]).toEqual([17, 34]);
  expect(z.people.map((p) => p.at)).toEqual([215, 224, 233, 242, 251]);
  expect(job(z, 270).after).toEqual([215, 225, 235, 245, 255]);
});

test("an owner without a task, a task with parts, a dropped one, a thread without tasks", () => {
  const m = model(small);
  const z = zone(m, 2);
  expect(at(z, "ada")).toMatchObject({ one: { does: "work" }, at: null });
  expect(z.steps.map((x) => [x.id, x.state])).toEqual([
    [21, "done"],
    [23, "run"],
    [24, ""],
    [26, ""],
  ]);
  expect(job(z, 23)).toMatchObject({ after: [21], part: "The calendar" });
  expect(job(z, 26).after).toEqual([23, 24]);
  expect(zone(m, 3)).toMatchObject({ total: 0, held: null, steps: [] });
});

test("a question that belongs to no task has a place of its own, and counts as no task", () => {
  const { read, project, forms } = small;
  const [asks] = many.read.asks[3];
  const mine = { ...asks, id: 5, sender: "小雨" }; // i18n-ignore: made up
  const groups = read.groups.map((g) => (g.id === 3 ? { ...g, waiting: 1 } : g));
  const z = zone(modelOf({ ...read, groups, asks: { 3: [mine] } }, project, forms, null), 3);
  expect(z).toMatchObject({ total: 0, held: { is: "ask", who: "小雨" }, steps: [{ id: -3.5, state: "ask" }] }); // i18n-ignore: made up
  expect(at(z, "小雨")?.at).toBe(-3.5); // i18n-ignore: made up
  // (not read yet: that it asks is known, and nothing is made up)
  expect(zone(modelOf({ ...read, groups }, project, forms, null), 3).held).toMatchObject({ is: "ask", says: "" });
});

test("a task says its outcome, its points and its result, and an older one none of them", () => {
  const steps = zone(model(many), 2).steps;
  const of = (id: number) => steps.find((x) => x.id === id)!;
  expect(of(22)).toMatchObject({ state: "done", result: "It works, and is twice as fast as before" });
  expect(of(24).outcome).toMatch(/^Ready to use/);
  expect(of(24).checkpoints!.map((p) => p.done)).toEqual([true, true, true, false, false, false]);
  expect(of(24)).not.toHaveProperty("result");
  for (const key of ["outcome", "checkpoints", "result"]) expect(of(25)).not.toHaveProperty(key);
});

test("in Headquarters who only waits, without a task, is not seen", () => {
  const { read, project, forms } = many;
  const wait = { kind: "wakeup", what: "", since: "2026-01-01T00:00:00Z" } as const;
  const waiting = { ...wait, until: null, wakeup: 1, card: null, pid: null };
  const team = read.members[project].map((m): Member => ({ ...m, status: "idle", action: null, waiting }));
  const none = {
    ...{ ...read, liveRuns: {}, asks: {} },
    members: { ...read.members, [project]: team },
    cards: { ...read.cards, [project]: [] },
  };
  expect(modelOf(none, project, forms, null).zones.some((z) => z.id === project)).toBe(false);
});

test("Headquarters is not seen for a task nobody is at, only for one that is worked on, asks or is stuck", () => {
  const { read, project, forms } = many;
  const [one] = read.members[project];
  const [some] = Object.values(read.cards).flat();
  const task: Card = {
    ...some,
    ...{ id: 900, status: "doing", assignee: one.name, flags: [], children: [], after: [], waiting_on: [] },
    ...{ parent: null, open: null, asks: null },
  };
  const seen = (card: Card, does: Partial<Member> = {}) => {
    const member: Member = { ...one, status: "idle", action: null, waiting: null, ...does };
    const members = { ...read.members, [project]: [member] };
    const cards = { ...read.cards, [project]: [card] };
    const m = modelOf({ ...read, liveRuns: {}, asks: {}, members, cards }, project, forms, null);
    return m.zones.some((z) => z.id === project);
  };
  expect(seen(task)).toBe(false);
  expect(seen(task, { status: "working" })).toBe(true);
  expect(seen({ ...task, flags: ["needs"] })).toBe(true);
  expect(seen({ ...task, flags: ["blocked"] })).toBe(true);
});

test("nothing going on: nobody does anything, nothing is held up", () => {
  const { zones } = model(quiet);
  expect(zones.map((z) => [z.id, z.done, z.total, z.held])).toEqual([[2, 2, 3, null]]);
  expect(zones[0].people).toMatchObject([{ one: { name: "ada", does: "free" }, at: null }]);
});

test("a step of somebody changes their words, and nothing in the model", () => {
  const { read, project, forms } = many;
  const reader = modelReader(project, forms);
  const first = reader(read);
  expect(reader(read, first.zones[0].id)).toBe(first);
  expect(reader({ ...read })).toBe(first);
  const words = nowReader(first, "failed");
  expect(words(read)["2:nora"]).toEqual({ kind: "edit", deed: "code", words: "" });
  const step = (m: Member): Member => (m.name === "nora" ? { ...m, action: { kind: "run", target: "cargo test" } } : m);
  const next = { ...read, members: { ...read.members, 2: read.members[2].map(step) } };
  expect(reader(next)).toBe(first);
  expect(words(next)["2:nora"]).toEqual({ kind: "run", deed: "test", words: "" });
  expect(reader({ ...next, cards: { ...read.cards, 9: read.cards[9].slice(0, 2) } })).not.toBe(first);
});

const card = (id: number, assignee: string, status: string, more = {}) => ({
  ...{ id, group_id: 2, title: `Step ${id}`, status, assignee, flags: [], updated_at: "2026-01-01T00:00:00Z" },
  ...more,
});
/** Two members in a row: the first one's step is stuck, and both wait for it. */
const read = (second: string) => {
  const wait = { kind: "card", card: 1 };
  const members = ["lead", "nina", "omar"].map((name) => ({
    ...{ name, is_lead: name === "lead", status: "idle", last_turn_at: null },
    waiting: name === "lead" ? null : wait,
  }));
  const group = { name: "", created_at: "2026-01-01T00:00:00Z" };
  return {
    groups: [
      { ...group, id: 1, threads: true },
      { ...group, id: 2, project: 1, title: "Thread", work: { state: "waits", goal: "Goal" } },
    ],
    members: { 1: members.map((m) => ({ ...m, waiting: null })), 2: members },
    cards: {
      2: [
        card(1, "nina", "doing", { open: { kind: "problem", text: "No photos" } }),
        card(2, second, "todo", { after: [1], waiting_on: [1] }),
      ],
    },
    ...{ liveRuns: {}, asks: {}, seen: {} },
  } as unknown as Read;
};
const places = (r: Read) => {
  const zone = modelOf(r, 1, {}, 2).zones.find((z) => z.id === 2)!;
  return { steps: zone.steps, at: Object.fromEntries(zone.people.map((p) => [p.one.name, p.at])) };
};

test("who waits for a step stands at their own, not at the one they wait for", () => {
  const { steps, at } = places(read("omar"));
  expect(steps[0].state).toBe("bad");
  expect(at).toMatchObject({ nina: 1, omar: 2 });
});

test("who waits for somebody else's step and has none stands at none", () => {
  expect(places(read("")).at).toMatchObject({ nina: 1, omar: null });
});

/** The scene of the test above, with other tasks and other things its members wait for. */
const thread = (
  cards: object[],
  waiting: Record<string, object | null>,
  asks: object[] = [],
  working: string[] = [],
) => {
  const r = read("omar") as unknown as { members: Record<number, Member[]> };
  const members = r.members[2].map((m) => ({
    ...{ ...m, waiting: waiting[m.name] ?? null },
    status: working.includes(m.name) ? "working" : "idle",
  }));
  const all = { ...r, members: { ...r.members, 2: members }, cards: { 2: cards }, asks: { 2: asks } };
  return zone(modelOf(all as unknown as Read, 1, {}, 2), 2);
};
const stuck = card(1, "nina", "doing", { open: { kind: "problem", by: "nina", text: "No photos", at: "2026-01-02" } });
const next = (id: number, who: string) => card(id, who, "todo", { after: [1], waiting_on: [1] });

test("who reported a problem is stuck at that task, not waiting at a later one of theirs", () => {
  const z = thread([stuck, next(2, "nina"), next(3, "omar")], {
    nina: { kind: "card", card: 1 },
    omar: { kind: "card", card: 1 },
  });
  expect(at(z, "nina")).toMatchObject({ at: 1, one: { does: "stuck", since: "2026-01-02" } });
  expect(at(z, "omar")).toMatchObject({ at: 3, one: { does: "wait" } });
  // (it is the task that is blocked: nobody's turn broke off)
  expect(z.held).toMatchObject({ is: "bad", who: "nina", at: 1, says: "No photos" });
});

test("what waits for the boss is the question; the name of the task only where there is none", () => {
  const boss = { nina: { kind: "boss", card: 1, what: "Step 1" } };
  const flagged = card(1, "nina", "doing", { flags: ["needs"], asks: 7 });
  const ask = { id: 7, sender: "nina", text: "May we delete the old photos?", created_at: "2026-01-02" };
  expect(thread([flagged], boss, [ask]).held).toMatchObject({ is: "ask", at: 1, says: ask.text });
  expect(thread([flagged], boss).held).toMatchObject({ is: "ask", at: 1, says: "Step 1" });
});

test("whoever works at a stuck task works there, and the task stays red", () => {
  const z = thread([stuck], {}, [], ["nina"]);
  expect(at(z, "nina")).toMatchObject({ at: 1, one: { does: "work" } });
  expect(job(z, 1)).toMatchObject({ state: "bad", member: "works", says: "No photos" });
});

test("a question to a colleague is said at its task, and does not wait for the boss", () => {
  const open = { kind: "question", by: "nina", text: "Which photos?", at: "2026-01-02" };
  const z = thread([card(1, "nina", "doing", { open })], {});
  expect(job(z, 1)).toMatchObject({ state: "question", says: "Which photos?" });
  expect(z.held?.is).not.toBe("ask");
  expect(asksOf(z)).toBe(0);
});

test("a turn that broke off is seen at the member and at the task it was at", () => {
  const r = read("omar") as unknown as { members: Record<number, Member[]> };
  const members = r.members[2].map((m) =>
    m.name === "nina" ? { ...m, status: "error", activity: "429 quota exceeded", waiting: null } : m,
  );
  const all = { ...r, members: { ...r.members, 2: members }, cards: { 2: [card(1, "nina", "doing")] } };
  const z = zone(modelOf(all as unknown as Read, 1, {}, 2), 2);
  expect(at(z, "nina")).toMatchObject({ at: 1, one: { does: "stuck" } });
  expect(job(z, 1)).toMatchObject({ state: "bad", member: "broke", says: "429 quota exceeded" });
  expect(z.held).toMatchObject({ is: "failed", who: "nina", says: "429 quota exceeded" });
});

test("an old broken turn is a quiet matter once no task is open, and a loud one before", () => {
  const r = read("omar") as unknown as { members: Record<number, Member[]> };
  const members = r.members[2].map((m) =>
    m.name === "nina" ? { ...m, status: "error", activity: "429 quota exceeded", waiting: null } : m,
  );
  const heldWith = (cards: object[]) => {
    const all = { ...r, members: { ...r.members, 2: members }, cards: { 2: cards } };
    return zone(modelOf(all as unknown as Read, 1, {}, 2), 2).held;
  };
  expect(heldWith([card(1, "nina", "done")])).toMatchObject({ is: "failed", who: "nina", over: true });
  expect(heldWith([card(1, "nina", "done"), card(2, "omar", "todo")])).not.toHaveProperty("over");
  expect(heldWith([])).not.toHaveProperty("over");
});

test("questions to the boss that name no task have places of their own, count and can be answered", () => {
  const ask = (id: number, sender: string) => ({ id, sender, text: `Question ${id}?`, created_at: "2026-01-02" });
  const mine = [card(1, "nina", "doing"), card(2, "omar", "doing"), card(3, "lead", "doing", { asks: 9 })];
  const z = thread(mine, {}, [ask(7, "nina"), ask(8, "omar"), ask(9, "lead")]);
  expect([1, 2, 3].map((id) => job(z, id).state)).toEqual(["run", "run", "ask"]);
  const loose = z.steps.filter((s) => s.id < 0);
  expect(loose.map((s) => [s.title, s.who, s.state, s.askId])).toEqual([
    ["Question 7?", "nina", "ask", 7],
    ["Question 8?", "omar", "ask", 8],
  ]);
  expect(new Set(loose.map((s) => s.id)).size).toBe(2);
  expect(loose.map((s) => at(z, s.who)?.at)).toEqual(loose.map((s) => s.id));
  expect(asksOf(z)).toBe(3);
});

test("two questions of one member that name no task can both be answered", () => {
  const ask = (id: number) => ({ id, sender: "lead", text: `Question ${id}?`, created_at: "2026-01-02" });
  const z = thread([card(1, "nina", "doing")], {}, [ask(7), ask(8)]);
  expect(z.steps.filter((s) => s.id < 0).map((s) => [s.title, s.askId])).toEqual([
    ["Question 7?", 7],
    ["Question 8?", 8],
  ]);
  expect(asksOf(z)).toBe(2);
});

test("a question that names no task has its own place also when its member asks at a task", () => {
  const ask = (id: number) => ({ id, sender: "nina", text: `Question ${id}?`, created_at: "2026-01-02" });
  const z = thread([card(1, "nina", "doing", { flags: ["needs"], asks: 7 })], {}, [ask(7), ask(8)]);
  expect(job(z, 1)).toMatchObject({ state: "ask", askId: 7 });
  expect(z.steps.filter((s) => s.id < 0).map((s) => [s.title, s.askId])).toEqual([["Question 8?", 8]]);
  expect(at(z, "nina")).toMatchObject({ at: 1 });
  expect(asksOf(z)).toBe(2);
});

test("two waiting tasks of one member show each its own question, and lead to it", () => {
  const ask = (id: number, at: string, text = `Question ${id}?`) => ({ id, sender: "nina", text, created_at: at });
  const waits = (id: number, more = {}) => card(id, "nina", "doing", { flags: ["needs"], ...more });
  const shown = (cards: object[], asks: object[]) => {
    const z = thread(cards, {}, asks);
    return z.steps.filter((x) => x.state === "ask").map((x) => [x.id > 0 ? x.id : x.title, x.says, x.askId]);
  };
  const [early, late] = ["2026-01-02T10:00:00Z", "2026-01-02T12:00:00Z"];
  const two = [ask(7, early), ask(8, late)];
  const turned = [
    [1, "Question 8?", 8],
    [2, "Question 7?", 7],
  ];
  // (the daemon says which)
  expect(shown([waits(1, { asks: 8 }), waits(2, { asks: 7 })], two)).toEqual(turned);
  // (it says one: the other question is the other task's)
  expect(shown([waits(1, { asks: 8 }), waits(2)], two)).toEqual(turned);
  // (it says neither: the one asked when the task was marked)
  expect(shown([waits(1, { updated_at: late }), waits(2, { updated_at: early })], two)).toEqual(turned);
  // (the question names its task, and #card-12 is not #card-1)
  const named = [ask(7, late, "For #card-2: which one?"), ask(8, early, "Like #card-12, which colour?")];
  expect(shown([waits(1, { updated_at: late }), waits(2, { updated_at: early })], named)).toEqual([
    [1, "Like #12, which colour?", 8],
    [2, "For #2: which one?", 7],
  ]);
  // (more questions than tasks: the task has one, and the other a place of its own)
  expect(shown([waits(1, { updated_at: late })], two)).toEqual([
    [1, "Question 8?", 8],
    ["Question 7?", "", 7],
  ]);
});

test("a question on a task with parts has its own place, with its answer, and counts once", () => {
  const ask = (id: number) => ({ id, sender: "nina", text: `Which one, ${id}?`, created_at: "2026-01-02" });
  const parted = card(1, "nina", "doing", { flags: ["needs"], asks: 7, children: [2, 3] });
  const parts = [card(2, "nina", "doing", { parent: 1 }), card(3, "omar", "doing", { parent: 1 })];
  const alone = thread([parted, ...parts], {}, [ask(7)]);
  expect(alone.steps.filter((x) => x.state === "ask")).toMatchObject([
    { title: "Which one, 7?", who: "nina", askId: 7 },
  ]);
  expect(alone.held).toMatchObject({ says: "Which one, 7?", askId: 7, more: 0 });
  // (its member asks at another task as well)
  const both = thread([parted, card(2, "nina", "doing", { parent: 1, flags: ["needs"], asks: 8 }), parts[1]], {}, [
    ...[ask(7), ask(8)],
  ]);
  expect(both.steps.filter((x) => x.state === "ask").map((x) => x.askId)).toEqual([8, 7]);
  expect(both.held).toMatchObject({ more: 1 });
});

test("a question still open when its task finished has its own place, with its answer", () => {
  const ask = { id: 7, sender: "nina", text: "Which one?", created_at: "2026-01-02" };
  const z = thread([card(1, "nina", "done", { asks: 7 }), card(2, "omar", "doing")], {}, [ask]);
  expect(z.steps.filter((x) => x.state === "ask")).toMatchObject([{ title: "Which one?", who: "nina", askId: 7 }]);
  expect(z.held).toMatchObject({ askId: 7, more: 0 });
});

test("every question counts in the Main thread too, and where a task does not say which one is its own", () => {
  const ask = (id: number) => ({ id, sender: "lead", text: `Question ${id}?`, created_at: "2026-01-02" });
  const three = [ask(7), ask(8), ask(9)];
  const count = (id: number, assignee: string) => {
    const groups = [
      { id: 1, name: "Shop", created_at: "2026-01-01" },
      { id: 2, project: 1, name: "T", created_at: "2026-01-01", work: { state: "working", owner: "lead" } },
    ];
    const members = ["lead", "nina"].map((name) => ({ name, status: "idle", waiting: null, kind: "agent" }));
    const cards = [card(1, assignee, "doing", { flags: ["needs"] })];
    const all = { ...read("omar"), groups, members: { [id]: members }, cards: { [id]: cards }, asks: { [id]: three } };
    return asksOf(zone(modelOf(all as unknown as Read, 1, {}, id), id));
  };
  // (three questions, and a task of somebody else that waits for the boss)
  expect([count(1, "nina"), count(2, "nina")]).toEqual([4, 4]);
  // (the task may be one of the three)
  expect([count(1, "lead"), count(2, "lead")]).toEqual([3, 3]);
});

test("a waiting task counts beside the questions of somebody else, also when who asked them has one too", () => {
  const ask = (id: number) => ({ id, sender: "lead", text: `Question ${id}?`, created_at: "2026-01-02" });
  const groups = [{ id: 1, name: "Shop", created_at: "2026-01-01" }];
  const members = ["lead", "nina"].map((name) => ({ name, status: "idle", waiting: null, kind: "agent" }));
  const count = (asks: object[], ...assignees: string[]) => {
    const cards = assignees.map((who, i) => card(i + 1, who, "doing", { flags: ["needs"] }));
    const all = { ...read("omar"), groups, members: { 1: members }, cards: { 1: cards }, asks: { 1: asks } };
    return asksOf(zone(modelOf(all as unknown as Read, 1, {}, 1), 1));
  };
  const three = [ask(7), ask(8), ask(9)];
  expect(count(three, "nina")).toBe(4);
  expect(count(three, "nina", "lead")).toBe(4);
  expect(count(three, "nina", "lead", "nina")).toBe(5);
  // (one question can be only one of two tasks)
  expect(count([ask(7)], "lead", "lead")).toBe(2);
});

test("many tasks dropped in a row are left out at once, and what came after waits for what came before", () => {
  // (each names all before it: the daemon hands on what a dropped task waited for)
  const all = (id: number) => Array.from({ length: id - 1 }, (_, i) => i + 1);
  const row = Array.from({ length: 60 }, (_, i) =>
    card(i + 1, "nina", "todo", { after: all(i + 1), ...(i > 0 && i < 59 && { dropped: "2026-01-02" }) }),
  );
  const z = thread(row, {});
  expect(z.steps.map((s) => [s.id, s.after])).toEqual([
    [1, []],
    [60, [1]],
  ]);
});

test("a thread that only stands still asks nothing, and a word to the boss does", () => {
  const still = (to_boss?: object) => {
    const r = read("omar") as unknown as { groups: object[] };
    const groups = r.groups.map((g) => ({ ...g, waiting: 0, work: { state: "stopped", owner: "lead", to_boss } }));
    const all = { ...r, groups, members: { 2: [] }, cards: { 2: [card(1, "nina", "todo")] }, asks: {} };
    return zone(modelOf(all as unknown as Read, 1, {}, 2), 2);
  };
  expect(still()).toMatchObject({ standing: "quiet", held: null });
  expect(asksOf(still())).toBe(0);
  const told = still({ message: 4, who: "lead", text: "Which key?" });
  expect(told.held).toMatchObject({ is: "ask", who: "lead", says: "Which key?" });
  expect(asksOf(told)).toBe(1);
});

test("a task put away is not on the map nor in the count, and what waited for it stays", () => {
  const z = thread([card(1, "nina", "done", { archived: "2026-01-02" }), card(2, "omar", "done", { after: [1] })], {});
  expect(z.steps.map((x) => [x.id, x.after])).toEqual([[2, []]]);
  expect([z.done, z.total]).toEqual([1, 1]);
});

test("a task with a stage of an older version is drawn as one at work", () => {
  expect(job(thread([card(1, "nina", "review")], {}), 1).state).toBe("run");
});

test("with all threads in view who only waits is not seen, unless nobody does anything", () => {
  const seen = (z: Zone) => z.front.map((p) => p.one.name);
  const waits = { kind: "card", card: 1 };
  const works = thread([card(1, "nina", "doing"), next(2, "omar")], { omar: waits }, [], ["nina"]);
  expect(works.people.map((p) => p.one.name)).toEqual(["nina", "omar"]);
  expect(seen(works)).toEqual(["nina"]);
  expect(seen(thread([stuck, next(2, "omar")], { nina: waits, omar: waits }))).toEqual(["nina"]);
  expect(seen(thread([card(1, "", "todo"), next(2, "omar")], { omar: waits }))).toEqual(["omar"]);
});

test("at a question stands the name of whoever asked, not of whoever has the task", () => {
  const ask = { id: 7, sender: "omar", text: "May we delete the old photos?", created_at: "2026-01-02" };
  const boss = { omar: { kind: "boss", card: 1, what: "Step 1" } };
  const asked = card(1, "nina", "doing", { flags: ["needs"], asks: 7 });
  const z = thread([asked], boss, [ask]);
  expect(at(z, "omar")).toMatchObject({ at: 1, one: { does: "ask" } });
  expect(job(z, 1)).toMatchObject({ state: "ask", who: "omar", says: ask.text });
  // (the question not read yet, and nobody known who asks)
  expect(job(thread([asked], boss), 1).who).toBe("omar");
  expect(job(thread([asked], {}), 1).who).toBe("nina");
});

test("only a step that waits for another one says so, with its title and without a number", () => {
  const mine = [card(1, "nina", "doing"), next(2, "nina"), next(3, "omar")];
  const wait = { kind: "card", card: 1, what: "Step 1" };
  const z = thread(mine, { nina: wait, omar: wait });
  // nina's later step waits for the one nina is at: there nina rests
  expect(at(z, "nina")).toMatchObject({ at: 1, one: { does: "free", since: "" } });
  expect(at(z, "omar")).toMatchObject({ at: 3, one: { does: "wait" } });
  const members = ["nina", "omar"].map((name) => ({ name, status: "idle", waiting: wait }));
  const words = nowReader({ zones: [z], links: [] }, "failed");
  const now = words({ members: { 2: members } } as unknown as Read);
  expect(now["2:nina"]).toBeUndefined();
  expect(now["2:omar"].words).toMatch(/Step 1$/);
  expect(now["2:omar"].words).not.toContain("#");
});

test.each([
  ["Outcome: It works.\n\nAll of it, also on a phone.", "It works.", "It works."],
  ["Prices are right.\n\nOutcome: The shop counts well.", "The shop counts well.", "The shop counts well."],
  ["Prices are right.\nIn every country.", null, "Prices are right."],
  // (an older daemon does not say the outcome)
  ["**Outcome:** It works.\nAll of it.", undefined, "It works."],
  ["Outcome:\nIt works.", null, "It works."],
  ["The outcome: it works.", null, "The outcome: it works."],
  ["", null, ""],
])("the goal %j of a thread is one line without a label", (goal, outcome, shown) => {
  const { read, project, forms } = shop;
  const id = read.groups.find((g) => g.work?.goal)!.id;
  const groups = read.groups.map((g) => (g.id === id ? { ...g, work: { ...g.work!, goal, outcome } } : g));
  expect(zone(modelOf({ ...read, groups }, project, forms, id), id).goal).toBe(shown);
});
