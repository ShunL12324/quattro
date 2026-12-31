// @vitest-environment happy-dom
import type { TFunction } from "i18next";
import { beforeAll, expect, it, vi } from "vitest";

import i18n, { initI18n } from "../i18n";
import type { Group } from "../lib/api";
import { buildPaletteSections } from "./paletteItems";

vi.mock("../design", () => ({
  Avatar: () => null,
  GroupMark: () => null,
  Icon: () => null,
}));
vi.mock("../lib/store", () => ({
  EMPTY: [],
  actions: {},
  threadToOpen: (id: number) => id,
}));

const groups: Group[] = [
  { id: 1, name: "Shop", threads: true } as Group,
  { id: 2, name: "Docs", threads: true } as Group,
  { id: 10, project: 1, name: "Shop 10", title: "Checkout" } as Group,
];

function goItems(term: string, t: TFunction<["app", "common"]>) {
  const sections = buildPaletteSections({
    term,
    cat: "groups",
    groups,
    members: [],
    forms: {},
    cards: [],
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

it("suppresses redundant badges while keeping kinds searchable in English and Chinese", async () => {
  await i18n.changeLanguage("en");
  const tEn = i18n.getFixedT("en", ["app", "common"] as const);
  const enItems = goItems("", tEn);

  const currentProject = enItems.find((i) => i.key === "g1")!;
  const otherProject = enItems.find((i) => i.key === "g2")!;
  const appSettings = enItems.find((i) => i.key === "settings")!;
  const groupSettings = enItems.find((i) => i.key === "set")!;
  const files = enItems.find((i) => i.key === "files")!;

  expect(currentProject.detail).toBe("Current project");
  expect(currentProject.badge).toBe("Project");
  expect(currentProject.showBadge).toBe(false);
  expect(otherProject.showBadge).toBe(true);
  expect(appSettings.badge).toBe("Settings");
  expect(appSettings.showBadge).toBe(false);
  expect(groupSettings.badge).toBe("Settings");
  expect(groupSettings.showBadge).toBe(false);
  expect(files.showBadge).toBe(true);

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
  const tZh = i18n.getFixedT("zh-CN", ["app", "common"] as const);
  const zhItems = goItems("", tZh);
  expect(zhItems.find((i) => i.key === "g1")?.showBadge).toBe(false);
  expect(zhItems.find((i) => i.key === "g2")?.showBadge).toBe(true);
  expect(zhItems.find((i) => i.key === "settings")?.showBadge).toBe(false);
  expect(zhItems.find((i) => i.key === "set")?.showBadge).toBe(false);
  expect(tZh("palette.placeholder")).toBe("搜索 Quattro"); // i18n-ignore: verifying zh-CN translation
  expect(tZh("palette.categories.groups")).toBe("前往"); // i18n-ignore: verifying zh-CN translation
  expect(tZh("threads.fork")).toBe("从这段聊天新建 thread"); // i18n-ignore: verifying zh-CN translation
  expect(i18n.getFixedT("zh-CN", "chat")("message.fork")).toBe("从这条消息新建 thread"); // i18n-ignore: verifying zh-CN translation
});
