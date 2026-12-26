// Made-up projects to draw and test the Members view with: what the store would hold, so every reader can read them.
// Nobody and nothing in them is real.
import type { Action, Card, Group, Member, Message, Run, ThreadWork, Waiting } from "../../lib/api";
import type { Read } from "./model";

export interface Scene {
  project: number;
  /** What everybody looks like: name → figure. */
  forms: Record<string, string>;
  read: Read;
}

/** The time in the scenes: Friday, ten in the morning. */
export const NOW = Date.parse("2026-01-09T10:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

type Step = Partial<Card> & Pick<Card, "id" | "title">;
interface Person {
  /** What they do now, since so many minutes. */
  at?: [Action["kind"], string, number];
  /** The task of their turn. */
  card?: number;
  waits?: Partial<Waiting> & Pick<Waiting, "kind" | "what">;
  /** Their turn broke off with these words. */
  error?: string;
}
interface Thread {
  id: number;
  title?: string;
  goal?: string;
  owner?: string;
  state?: ThreadWork["state"];
  after?: number[];
  people?: Record<string, Person>;
  steps?: Step[];
  /** A decision the boss has open: who asks, about which task. */
  ask?: { id: number; who: string; card?: number; text: string };
  /** What somebody told the boss last. */
  told?: ThreadWork["to_boss"];
}

const done = (id: number, title: string, assignee: string, more: Partial<Card> = {}): Step => ({
  ...{ id, title, assignee, status: "done", ...more },
});
const doing = (id: number, title: string, assignee: string, more: Partial<Card> = {}): Step => ({
  ...{ id, title, assignee, status: "doing", ...more },
});
const todo = (id: number, title: string, after: number[] = [], more: Partial<Card> = {}): Step => ({
  ...{ id, title, after, status: "todo", ...more },
});
const says = (kind: NonNullable<Card["open"]>["kind"], by: string, minutes: number, text: string) => ({
  open: { kind, by, message: 1, at: ago(minutes), text },
});

const POINTS = [
  "The old way is measured",
  "It works on made-up data",
  "It works on real data",
  "The tests pass",
  "Tried on three phones",
  "The words are checked by somebody else",
];
/** What a task says of its end and the way there. Every second one says nothing, as older tasks do. */
const told = ({ id, status, title }: Step): Partial<Card> => {
  if (id % 2) return {};
  const points = POINTS.slice(0, 2 + (id % 5));
  const ticked = status === "done" ? points.length : status === "doing" ? Math.ceil(points.length / 2) : 0;
  return {
    outcome: `Ready to use, and tried on a phone: ${title}`,
    checkpoints: points.map((text, i) => ({ text, done: i < ticked, at: i < ticked ? ago(90 - i) : null })),
    result:
      status === "done"
        ? { text: "It works, and is twice as fast as before", message: 1, by: "ada", at: ago(80) }
        : null,
  };
};

function scene(team: Record<string, string>, threads: Thread[]): Scene {
  const names = Object.keys(team);
  const read: Read = { groups: [], members: {}, cards: {}, liveRuns: {}, asks: {}, seen: {} };
  const project = threads[0].id;
  for (const t of threads) {
    const main = t.id === project;
    const owner = main ? names[0] : (t.owner ?? names[0]);
    const steps = t.steps ?? [];
    const isDone = new Set(steps.filter((c) => c.status === "done").map((c) => c.id));
    const cards = steps.map((c): Card => {
      const waiting_on = (c.after ?? []).filter((id) => !isDone.has(id));
      return {
        ...{ group_id: t.id, body: "", status: "todo", flags: [], assignee: null, created_by: owner },
        ...{ created_at: ago(600), updated_at: ago(600 - (c.id % 100)) },
        ...{ after: [], ...told(c), ...c, waiting_on },
        children: steps.filter((x) => x.parent === c.id).map((x) => x.id),
        asks: t.ask && t.ask.card === c.id ? t.ask.id : null,
      };
    });
    const leaves = cards.filter((c) => !c.children?.length && !c.dropped);
    const working = Object.entries(t.people ?? {}).filter(([, p]) => p.at);
    const work: ThreadWork = {
      ...{ goal: t.goal ?? "", owner, state: t.state ?? (working.length ? "working" : "idle"), since: ago(45) },
      ...{ note: null, after: t.after ?? [], waiting_on: t.after ?? [], to_boss: t.told },
      steps: { done: leaves.filter((c) => c.status === "done").length, total: leaves.length },
    };
    const title = t.title ?? "Headquarters";
    read.groups.push({
      ...{ id: t.id, name: title, cwd: "", created_at: ago(5000 - t.id), waiting: t.ask ? 1 : 0 },
      ...{ at_work: working.map(([name]) => name), failed: [], stopped: [] },
      ...(main ? { threads: true, thread_tasks: true } : { project, title, work }),
      failed: Object.entries(t.people ?? {}).flatMap(([name, p]) => (p.error ? [name] : [])),
    } satisfies Group);
    read.cards[t.id] = cards;
    read.asks[t.id] = t.ask
      ? [
          {
            ...{ id: t.ask.id, group_id: t.id, sender: t.ask.who, text: t.ask.text, mentions: ["boss"], kind: "ask" },
            ...{ reply_to: null, attachments: [], created_at: ago(12) },
          } satisfies Message,
        ]
      : [];
    read.members[t.id] = names.map((name, i): Member => {
      const p = t.people?.[name] ?? {};
      const asks = t.ask?.who === name;
      const waiting: Waiting | null =
        p.waits || asks
          ? {
              ...{ kind: "boss", what: t.ask?.text ?? "", card: asks ? (t.ask!.card ?? null) : null },
              ...{ since: ago(12), until: null, wakeup: null, pid: null, ...p.waits },
            }
          : null;
      if (p.at)
        read.liveRuns[`${t.id}:${name}`] = {
          ...{ id: t.id * 100 + i, group_id: t.id, member_id: i, member: name, engine: "claude", status: "running" },
          ...{ started_at: ago(p.at[2]), ended_at: null, error: null, log_path: "", steps: 9, files: [] },
          card_id: p.card ?? null,
        } satisfies Run;
      return {
        ...{ id: t.id * 100 + i, group_id: t.id, name, figure: team[name], role: "", engine: "claude", model: null },
        ...{ effort: null, instructions: "", is_lead: name === owner, session_id: null, cursor: 0 },
        ...{ created_at: ago(9000), last_turn_at: t.people?.[name] ? ago(8) : null, activity: p.error ?? "" },
        status: p.at ? "working" : p.error ? "error" : "idle",
        action: p.at ? { kind: p.at[0], target: p.at[1], since: ago(1) } : null,
        waiting: p.at || p.error ? null : waiting,
      };
    });
  }
  return { project, forms: team, read };
}

const TEAM = {
  ...{ ada: "lin", milo: "bo", nora: "chen", felix: "dawei", yuki: "fang", omar: "hao", lena: "jun" },
  ...{ ravi: "mei", clara: "rui", christopher: "tao", 小林: "xiaoyu", 阿远: "yan", ines: "bo", tomas: "chen" }, // i18n-ignore: made up
};

/** Eleven threads, fourteen members: a question to the boss, something stuck, something handed in, a thread that
 *  waits for another, somebody at work in two threads, and quiet ones. */
export const many = scene(TEAM, [
  {
    id: 1,
    people: { ada: { at: ["read", "notes/week.md", 3] }, milo: { at: ["web", "tide tables", 6], card: 11 } },
    steps: [doing(11, "Look up which harbours publish their tides", "milo")],
  },
  {
    ...{ id: 2, title: "Rain map that moves with the clouds", owner: "nora" },
    goal: "The map shows the next two hours of rain, and runs smoothly on an old phone",
    people: {
      nora: { at: ["edit", "src/map/clouds.ts", 14], card: 24 },
      felix: { at: ["run", "pnpm test map", 5], card: 25 },
      yuki: { waits: { kind: "card", what: "Draw the clouds between two pictures", card: 24 } },
    },
    steps: [
      done(21, "Read the radar pictures", "nora"),
      done(22, "Choose the colours of the rain", "yuki", { after: [21] }),
      done(23, "Cut the map into tiles", "felix", { after: [21] }),
      doing(24, "Draw the clouds between two pictures", "nora", { after: [22] }),
      doing(25, "Load only the tiles in view", "felix", { after: [23] }),
      todo(26, "Slider for the time", [24], { assignee: "yuki" }),
      todo(27, "Try it on the old phone", [25, 26], { assignee: "felix" }),
    ],
  },
  {
    ...{ id: 3, title: "Warnings before a storm", owner: "omar", state: "asks" },
    goal: "Everybody in the path of a storm is told an hour before",
    ask: {
      ...{ id: 900, who: "omar", card: 33 },
      text: "**Two texts are ready.** May a storm warning ring at night, also when the phone is silent?",
    },
    people: { omar: {}, lena: { at: ["edit", "server/warn.rs", 9], card: 34 } },
    steps: [
      done(31, "Collect the official warnings", "omar"),
      done(32, "Find who is in the path", "lena", { after: [31] }),
      doing(33, "Sound and text of the warning", "omar", { after: [32] }),
      doing(34, "Send to many phones at once", "lena", { after: [32] }),
      todo(35, "Rehearse with a storm of last year", [33, 34]),
    ],
  },
  {
    ...{ id: 4, title: "Payments for the yearly plan", owner: "ravi" },
    goal: "The yearly plan can be bought and given back in the app",
    people: {
      ravi: { waits: { kind: "review", what: "", card: 42 } },
      clara: { at: ["read", "docs/refunds.md", 4], card: 43 },
    },
    steps: [
      done(41, "Prices for every country", "ravi"),
      doing(42, "Buy the plan", "ravi", {
        after: [41],
        ...says("problem", "ravi", 38, "The bank's test account is locked, and only the bank can open it again"),
      }),
      doing(43, "Give the money back", "clara", { after: [41] }),
      todo(44, "Receipt by mail", [42]),
      todo(45, "Buy and give back once for real", [43, 44]),
    ],
  },
  {
    ...{ id: 5, title: "小组件：桌面上直接看今天的天气", owner: "小林" }, // i18n-ignore: made up
    goal: "手机桌面放一个小组件，不打开应用也能看到今天的天气", // i18n-ignore: made up
    people: { 小林: { at: ["edit", "widget/today.swift", 21], card: 53 }, 阿远: {} }, // i18n-ignore: made up
    steps: [
      done(51, "确定三种尺寸各显示什么", "小林"), // i18n-ignore: made up
      done(52, "每小时在后台更新一次数据", "阿远", { after: [51] }), // i18n-ignore: made up
      doing(53, "画出三种尺寸，深色和浅色都要", "小林", { after: [51] }), // i18n-ignore: made up
      doing(54, "没有网络时显示上一次的天气和时间", "阿远", {
        // i18n-ignore: made up
        after: [52],
        ...says("finished", "阿远", 16, "没有网络时显示上一次的天气"), // i18n-ignore: made up
      }),
      todo(55, "在三台手机上试用一天", [53, 54]), // i18n-ignore: made up
    ],
  },
  {
    ...{ id: 6, title: "New start page", owner: "christopher", state: "waits", after: [2] },
    goal: "The first thing you see is whether you need an umbrella",
    people: { christopher: { waits: { kind: "wakeup", what: "Waiting for the rain map" } } },
    steps: [
      done(61, "Three sketches", "christopher"),
      doing(
        62,
        "Umbrella or no umbrella, in one sentence that also works when the weather changes at noon",
        "christopher",
        {
          after: [61],
        },
      ),
      todo(63, "Put the rain map in", [62]),
    ],
  },
  {
    ...{ id: 7, title: "Older phones start in under two seconds", owner: "ines" },
    goal: "Start in under two seconds on a phone from 2019",
    people: { ines: { at: ["run", "trace start", 33], card: 72 }, clara: { at: ["search", "loadFonts", 2], card: 73 } },
    steps: [
      done(71, "Measure the start", "ines"),
      doing(72, "Read the places only when they are needed", "ines", { after: [71] }),
      doing(73, "One font instead of four", "clara", { after: [71] }),
      todo(74, "Measure again", [72, 73], { assignee: "ines" }),
    ],
  },
  {
    ...{ id: 8, title: "Words for people who cannot see the map", owner: "tomas" },
    goal: "A screen reader says the weather as well as the map shows it",
    people: { tomas: { error: "The connection to the engine was lost" } },
    steps: [
      done(81, "List what is only a picture", "tomas"),
      doing(82, "A sentence for every map", "tomas", { after: [81] }),
    ],
  },
  {
    ...{ id: 9, title: "Translations: Portuguese and Dutch", owner: "milo" },
    goal: "The whole app in Portuguese and Dutch",
    steps: [done(91, "Portuguese", "milo"), done(92, "Dutch", "milo"), todo(93, "Let somebody from there read it")],
  },
  {
    ...{ id: 10, title: "Snow depth in the mountains", owner: "yuki" },
    goal: "Snow depth for every ski area, new each morning",
    steps: [todo(101, "Find who measures it"), todo(102, "Read it every morning", [101])],
  },
  { ...{ id: 11, title: "Ideas for the summer", owner: "ada" } },
]);

const PARTS = ["Search", "Lists", "Letters", "Pictures", "Sharing"];
const HANDS = ["nora", "felix", "yuki", "omar", "lena"];
/** One thread, 34 tasks: five branches of six leave the plan and meet at the end; each is a bit further than the next. */
export const branches = scene(TEAM, [
  { id: 1 },
  {
    ...{ id: 2, title: "The library app, rebuilt", owner: "nora" },
    goal: "Everything the old app could do, in the new one",
    people: Object.fromEntries(
      HANDS.map((name, i) => [name, { at: ["edit", `src/part-${i + 1}.ts`, 4 + i * 7], card: 210 + i * 10 + 5 - i }]),
    ),
    steps: [
      done(201, "What the old app can do", "nora"),
      done(202, "The plan", "nora", { after: [201] }),
      ...PARTS.flatMap((part, i) =>
        ["read the old one", "data", "page", "small screen", "texts", "try it out"].map((what, k): Step => {
          const id = 210 + i * 10 + k;
          const status = k < 5 - i ? "done" : k === 5 - i ? "doing" : "todo";
          return { ...{ id, title: `${part}: ${what}`, status, assignee: HANDS[i] }, after: [k ? id - 1 : 202] };
        }),
      ),
      todo(270, "Move everybody's books over", [215, 225, 235, 245, 255]),
      todo(271, "Switch the old app off", [270]),
    ],
  },
]);

/** Three members; a thread whose owner has no task of their own, one without any task, a task with parts, a dropped one. */
export const small = scene({ ada: "lin", ben: "hao", 小雨: "xiaoyu" }, [
  // i18n-ignore: made up
  { id: 1 },
  {
    ...{ id: 2, title: "Garden calendar", owner: "ada" },
    goal: "What to sow, week by week",
    people: { ada: { at: ["think", "", 2] }, ben: { at: ["edit", "calendar.ts", 11], card: 23 } },
    steps: [
      done(21, "List of plants", "ben"),
      todo(22, "The calendar", [21], { status: "doing" }),
      doing(23, "Weeks", "ben", { parent: 22 }),
      todo(24, "Rain days", [], { parent: 22, assignee: "ben" }),
      done(25, "Moon phases", "ben", { after: [22], dropped: "Nobody asked for it" }),
      todo(26, "Print it", [25]),
    ],
  },
  {
    ...{ id: 3, title: "名字和图标", owner: "小雨" }, // i18n-ignore: made up
    people: { 小雨: { at: ["search", "图标", 1] } }, // i18n-ignore: made up
  },
]);

/** Nothing goes on: one thread at rest, and one that has not begun. */
export const quiet = scene({ ada: "lin", ben: "hao", 小雨: "xiaoyu" }, [
  // i18n-ignore: made up
  { id: 1 },
  {
    ...{ id: 2, title: "Garden calendar", owner: "ada", goal: "What to sow, week by week" },
    steps: [done(21, "List of plants", "ben"), done(22, "Weeks", "ben", { after: [21] }), todo(23, "Print it", [22])],
  },
  { ...{ id: 3, title: "名字和图标", owner: "小雨" } }, // i18n-ignore: made up
]);

/** A shop as it was found in the real app: five threads, fourteen members, and one of them answers for three threads. */
export const shop = scene(
  {
    ...{ lead: "lin", lin: "bo", kim: "chen", sam: "dawei", tom: "fang", olaf: "hao", ada: "jun", rui: "mei" },
    ...{ bo: "rui", yara: "tao", mei: "xiaoyu", jun: "yan", ines: "bo", vera: "chen" },
  },
  [
    { id: 1 },
    {
      ...{ id: 2, title: "Checkout on one page", owner: "lead", state: "asks", goal: "Buy on one page" },
      ask: { id: 910, who: "lead", card: 24, text: "May we delete the old photos after the move?" },
      people: {
        lin: { at: ["run", "echo step", 3], card: 25 },
        kim: { waits: { kind: "card", what: "Pay with one click", card: 24 } },
      },
      steps: [
        done(21, "Draw the page", "kim"),
        done(22, "Address", "lin", { after: [21] }),
        done(23, "Cart", "lin", { after: [22] }),
        doing(24, "Pay with one click", "lead", { after: [23] }),
        doing(25, "Move the old cart over", "lin", { after: [23] }),
        todo(26, "Try it on a phone", [24, 25], { assignee: "kim" }),
        todo(27, "Switch over", [26]),
      ],
    },
    {
      ...{ id: 3, title: "Prices in two currencies", owner: "lead", goal: "Every price in euro and dollar" },
      people: {
        lead: { at: ["run", "echo step", 5] },
        ada: { waits: { kind: "card", what: "Tax is right in every country", card: 33 } },
        rui: { at: ["think", "", 2], card: 33 },
        bo: { at: ["run", "echo step", 4], card: 34 },
        yara: { at: ["edit", "rates.ts", 4], card: 35 },
      },
      steps: [
        done(31, "Where the rates come from", "ada"),
        done(32, "Two prices for each thing", "bo", { after: [31] }),
        doing(33, "Tax is right in every country", "rui", { after: [32] }),
        doing(34, "Receipts in both currencies", "bo", { after: [32] }),
        doing(35, "Rates every hour", "yara", { after: [32] }),
        todo(36, "Buy once in each", [33, 34, 35], { assignee: "ada" }),
      ],
    },
    {
      ...{ id: 4, title: "Photos load faster", owner: "sam", goal: "A page of photos in a second" },
      people: {
        sam: { waits: { kind: "review", what: "", card: 42 } },
        tom: { waits: { kind: "card", what: "Make small copies", card: 42 } },
        olaf: { at: ["run", "echo step", 6], card: 43 },
      },
      steps: [
        done(41, "Measure the page", "sam"),
        doing(42, "Make small copies", "sam", {
          after: [41],
          ...says("problem", "sam", 12, "The test server refuses the login since this morning"),
        }),
        doing(43, "Load what is seen first", "olaf", { after: [41] }),
        todo(44, "Clean the storage", [42], { assignee: "tom" }),
        todo(45, "Copies for old photos", [44]),
        todo(46, "Measure again", [43, 45]),
        todo(47, "Try it on a slow line", [46]),
        todo(48, "Switch over", [47]),
      ],
    },
    {
      ...{ id: 5, title: "Search feels slow", owner: "lead", goal: "An answer before the finger is up" },
      people: {
        lead: { at: ["edit", "plan.md", 5] },
        mei: { at: ["run", "echo step", 3], card: 53 },
        jun: { waits: { kind: "card", what: "Ask less often", card: 53 } },
        ines: { at: ["edit", "index.ts", 8], card: 54 },
      },
      steps: [
        done(51, "Measure it", "mei"),
        done(52, "Find the slow part", "ines", { after: [51] }),
        doing(53, "Ask less often", "mei", { after: [52] }),
        doing(54, "A smaller index", "ines", { after: [52] }),
        todo(55, "Measure again", [53, 54], { assignee: "jun" }),
      ],
    },
    {
      ...{ id: 6, title: "Mail after the order", owner: "vera", goal: "One mail that says all of it" },
      steps: [
        todo(61, "The words"),
        todo(62, "How it looks", [61]),
        todo(63, "Send it", [62]),
        todo(64, "Try it with three shops", [63]),
      ],
    },
  ],
);

export const SCENES = { many, branches, shop, small, quiet };
