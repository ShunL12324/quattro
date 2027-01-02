// @vitest-environment happy-dom
import type { TFunction } from "i18next";
import { beforeAll, expect, it, vi } from "vitest";

import i18n, { initI18n } from "../i18n";
import type { Card, Group, Message } from "../lib/api";
import { goTo } from "../lib/focus";
import { actions } from "../lib/store";
import { buildPaletteSections } from "./paletteItems";

vi.mock("../design", () => ({
  Avatar: () => null,
  GroupMark: () => null,
  Icon: () => null,
}));
vi.mock("../lib/focus", () => ({ goTo: vi.fn(() => Promise.resolve(true)) }));
vi.mock("../lib/store", () => ({
  EMPTY: [],
  actions: { openCard: vi.fn(), open: vi.fn() },
  getState: () => ({ active: 1 }),
  threadToOpen: (id: number) => id,
}));

const groups: Group[] = [
  { id: 1, name: "Shop", threads: true } as Group,
  { id: 2, name: "Docs", threads: true } as Group,
  { id: 10, project: 1, name: "Shop 10", title: "Checkout" } as Group,
];

function goItems(term: string, t: TFunction<["app", "common", "tasks"]>) {
  const sections = buildPaletteSections({
    term,
    cat: "groups",
    groups,
    members: [],
    forms: {},
    cards: {},
    messages: [],
    found: null,
    libDocs: null,
    libFound: null,
    active: 10,
    hasChanges: true,
    onNew: () => {},
    t,
  });
  return sections.find((s) => s.key === "groups")?.items ?? [];
}

beforeAll(async () => {
  await initI18n("en");
});

it("shows uniform kind labels while keeping kinds searchable in English and Chinese", async () => {
  await i18n.changeLanguage("en");
  const tEn = i18n.getFixedT("en", ["app", "common", "tasks"] as const);
  const enItems = goItems("", tEn);

  const currentProject = enItems.find((i) => i.key === "g1")!;
  const otherProject = enItems.find((i) => i.key === "g2")!;
  const appSettings = enItems.find((i) => i.key === "settings")!;
  const groupSettings = enItems.find((i) => i.key === "set")!;
  const library = enItems.find((i) => i.key === "library")!;

  expect(currentProject.detail).toBe("Current project");
  expect(currentProject.badge).toBe("Project");
  expect(currentProject.showBadge).toBe(false);
  expect(otherProject.showBadge).toBe(true);
  expect(appSettings.badge).toBe("Command");
  expect(appSettings.showBadge).not.toBe(false);
  expect(groupSettings.badge).toBe("Settings");
  expect(groupSettings.showBadge).not.toBe(false);
  expect(library.showBadge).not.toBe(false);

  // Kinds stay searchable even when the visual badge is hidden.
  expect(goItems("project", tEn).some((i) => i.key === "g1")).toBe(true);
  expect(goItems("settings", tEn).map((i) => i.key)).toContain("settings");
  expect(goItems("settings", tEn).map((i) => i.key)).toContain("set");

  // Labels match Related screens #6 and #8 in English.
  expect(tEn("palette.placeholder")).toBe("Search Quattro");
  expect(tEn("palette.categories.groups")).toBe("Go to");
  expect(tEn("threads.fork")).toBe("Start a thread from this chat");
  expect(i18n.getFixedT("en", "chat")("message.fork")).toBe("Start a thread from this message");

  await i18n.changeLanguage("zh-CN");
  const tZh = i18n.getFixedT("zh-CN", ["app", "common", "tasks"] as const);
  const zhItems = goItems("", tZh);
  expect(zhItems.find((i) => i.key === "g1")?.showBadge).toBe(false);
  expect(zhItems.find((i) => i.key === "g2")?.showBadge).toBe(true);
  expect(zhItems.find((i) => i.key === "settings")?.showBadge).not.toBe(false);
  expect(zhItems.find((i) => i.key === "set")?.showBadge).not.toBe(false);
  expect(tZh("palette.placeholder")).toBe("搜索 Quattro"); // i18n-ignore: verifying zh-CN translation
  expect(tZh("palette.categories.groups")).toBe("前往"); // i18n-ignore: verifying zh-CN translation
  expect(tZh("threads.fork")).toBe("从这段聊天新建 thread"); // i18n-ignore: verifying zh-CN translation
  expect(tZh("threads.toOrigin")).toBe("跳到原消息"); // i18n-ignore: verifying zh-CN translation
  expect(tZh("threads.toOriginChat")).toBe("返回原对话"); // i18n-ignore: verifying zh-CN translation
  expect(i18n.getFixedT("zh-CN", "chat")("message.fork")).toBe("从这条消息新建 thread"); // i18n-ignore: verifying zh-CN translation
});

it("shows task states with matching tones and capitalizes people names in tasks and messages", async () => {
  const card = (id: number, over: Partial<Card>): Card =>
    ({
      id,
      group_id: 10,
      title: `Task ${id}`,
      status: "doing",
      assignee: "xiaoyu",
      flags: [],
      updated_at: "2026-12-31T10:00:00Z",
      ...over,
    }) as Card;

  const cards: Card[] = [
    card(4, { title: "VAT for 12 countries", flags: ["blocked"] }),
    card(5, { title: "Need signoff", flags: ["needs"], assignee: "mei" }),
    card(6, { title: "Active step", assignee: "priya" }),
    card(7, { title: "Queued step", status: "todo", assignee: "" }),
    card(8, { title: "Shipped step", status: "done", assignee: "kai" }),
    card(9, { title: "Abandoned step", status: "done", dropped: "No longer needed", assignee: "kai" }),
    card(10, {
      title: "Reported stuck",
      open: { kind: "problem", by: "mei", at: "2026-12-31T10:00:00Z", message: 1, text: "API down" },
    }),
  ];
  const messages: Message[] = [
    {
      id: 101,
      group_id: 10,
      sender: "mei",
      kind: "chat",
      text: "VAT split across 12 countries",
      mentions: [],
      created_at: "2026-12-31T13:43:00Z",
    } as unknown as Message,
    {
      id: 102,
      group_id: 10,
      sender: "boss",
      kind: "chat",
      text: "Check VAT totals",
      mentions: [],
      created_at: "2026-12-31T13:44:00Z",
    } as unknown as Message,
  ];

  await i18n.changeLanguage("en");
  const tEn = i18n.getFixedT("en", ["app", "common", "tasks"] as const);
  expect(tEn("threads.toOrigin")).toBe("Go to original message");
  expect(tEn("threads.toOriginChat")).toBe("Go to original chat");

  const enSections = buildPaletteSections({
    term: "",
    cat: "all",
    groups,
    members: [],
    forms: {},
    cards: { 10: cards },
    messages,
    found: null,
    libDocs: null,
    libFound: null,
    active: 10,
    hasChanges: true,
    onNew: () => {},
    t: tEn,
  });
  const enTasks = enSections.find((s) => s.key === "tasks")!.items;
  expect(enTasks.find((i) => i.key === "c4")).toMatchObject({
    detail: "Xiaoyu · Checkout",
    badge: "Blocked",
    badgeTone: "bad",
  });
  expect(enTasks.find((i) => i.key === "c5")).toMatchObject({
    detail: "Mei · Checkout",
    badge: "Waiting for you",
    badgeTone: "warn",
  });
  expect(enTasks.find((i) => i.key === "c6")).toMatchObject({
    detail: "Priya · Checkout",
    badge: "In progress",
    badgeTone: "info",
  });
  expect(enTasks.find((i) => i.key === "c7")).toMatchObject({
    detail: "Checkout",
    badge: "To do",
    badgeTone: undefined,
  });
  expect(enTasks.find((i) => i.key === "c8")).toMatchObject({
    detail: "Kai · Checkout",
    badge: "Finished",
    badgeTone: "good",
  });
  expect(enTasks.find((i) => i.key === "c9")).toMatchObject({
    detail: "Kai · Checkout",
    badge: "Dropped",
    badgeTone: undefined,
  });
  expect(enTasks.find((i) => i.key === "c10")).toMatchObject({
    badge: "Blocked",
    badgeTone: "bad",
  });

  const enMsgs = enSections.find((s) => s.key === "messages")!.items;
  expect(enMsgs.find((i) => i.key === "t101")!.detail).toMatch(/^Mei · /);
  expect(enMsgs.find((i) => i.key === "t102")!.detail).toMatch(/^You · /);

  // Searching by "blocked" or lowercase "mei" still finds the right tasks and messages.
  const blockedHits = buildPaletteSections({
    term: "blocked",
    cat: "tasks",
    groups,
    members: [],
    forms: {},
    cards: { 10: cards },
    messages,
    found: null,
    libDocs: null,
    libFound: null,
    active: 10,
    hasChanges: true,
    onNew: () => {},
    t: tEn,
  });
  expect(blockedHits[0]?.items.map((i) => i.key)).toEqual(["c4", "c10"]);

  await i18n.changeLanguage("zh-CN");
  const tZh = i18n.getFixedT("zh-CN", ["app", "common", "tasks"] as const);
  const zhSections = buildPaletteSections({
    term: "",
    cat: "tasks",
    groups,
    members: [],
    forms: {},
    cards: { 10: cards },
    messages,
    found: null,
    libDocs: null,
    libFound: null,
    active: 10,
    hasChanges: true,
    onNew: () => {},
    t: tZh,
  });
  expect(zhSections[0]?.items.find((i) => i.key === "c4")).toMatchObject({
    detail: "Xiaoyu · Checkout",
    badge: "受阻", // i18n-ignore: verifying zh-CN translation
    badgeTone: "bad",
  });
});

it("finds the tasks of every thread, names the thread and opens the task there", async () => {
  await i18n.changeLanguage("en");
  const card = (id: number, title: string, over: Partial<Card> = {}) =>
    ({ id, title, status: "todo", assignee: "mei", flags: [], ...over }) as Card;
  const all: Group[] = [
    ...groups,
    { id: 11, project: 1, name: "Shop 11", title: "Prices", closed_at: "2026-12-31T10:00:00Z" } as Group,
  ];
  const tasksFor = (term: string, active: number) =>
    buildPaletteSections({
      term,
      cat: "tasks",
      groups: all,
      members: [],
      forms: {},
      cards: {
        1: [card(3, "Ask the bank about VAT")],
        2: [card(4, "VAT in another project")],
        10: [card(5, "VAT for 12 countries", { flags: ["blocked"] }), card(6, "Address form")],
        11: [card(7, "Show VAT", { status: "done" })],
      },
      messages: [],
      found: null,
      libDocs: null,
      libFound: null,
      active,
      hasChanges: false,
      onNew: () => {},
      t: i18n.getFixedT("en", ["app", "common", "tasks"] as const),
    })[0]?.items ?? [];

  // the open chat's first; another project's never
  expect(tasksFor("vat", 1).map((i) => [i.key, i.detail, i.badge])).toEqual([
    ["c3", "Mei · Main thread", "To do"],
    ["c5", "Mei · Checkout", "Blocked"],
    ["c7", "Mei · Prices", "Finished"],
  ]);
  expect(tasksFor("vat", 10).map((i) => i.key)).toEqual(["c5", "c3", "c7"]);
  // nothing typed: the open chat's only; a thread's title does not find all its tasks
  expect(tasksFor("", 1).map((i) => i.key)).toEqual(["c3"]);
  expect(tasksFor("checkout", 1)).toEqual([]);

  const [here, there] = tasksFor("vat", 1);
  here.run();
  expect(goTo).not.toHaveBeenCalled();
  expect(actions.openCard).toHaveBeenLastCalledWith(3);
  there.run();
  expect(goTo).toHaveBeenCalledExactlyOnceWith(10);
  await vi.waitFor(() => expect(actions.openCard).toHaveBeenLastCalledWith(5));
});
