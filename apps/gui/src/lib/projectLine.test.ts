// A project's line: "Everybody is free" stands only when nobody waits for the boss or for a retry.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import i18n, { initI18n } from "../i18n";
import en from "../i18n/locales/en/app.json";
import zh from "../i18n/locales/zh-CN/app.json";
import type { Group, Message } from "./api";
import { projectLine } from "./projectLine";

const at = new Date(2027, 0, 1, 17, 15).toISOString();
const group = (id: number, more: Partial<Group> = {}): Group => ({
  id,
  name: "Orchard",
  cwd: "",
  created_at: at,
  ...(id === 1 ? { threads: true } : { project: 1, title: "Prices" }),
  ...more,
});
const line = (groups: Group[], asks: Record<number, Message[]> = {}) =>
  projectLine({ groups, asks, seen: {} }, 1, i18n.getFixedT(null, ["app", "common"]) as never);
const retrying = [{ name: "lead", at }];

// (the time stands without its date only on the same day)
beforeAll(() => void vi.useFakeTimers({ now: new Date(at), toFake: ["Date"] }));
afterAll(() => void vi.useRealTimers());

describe.each([
  ["en", en.office.allFree, "Lead: Tries again at 17:15"],
  ["zh-CN", zh.office.allFree, "17:15"],
])("the project's line in %s", (locale, free, again) => {
  beforeAll(async () => {
    await initI18n("en");
    await i18n.changeLanguage(locale);
  });
  afterAll(async () => {
    await i18n.changeLanguage("en");
  });

  it("says that everybody is free when it is true", () => {
    expect(line([group(1), group(2)])).toBe(free);
    // neither a closed thread nor another project's counts
    expect(line([group(1), group(2, { closed_at: at, retrying }), group(3, { project: 9, retrying })])).toBe(free);
  });

  it("says who is tried again and when, in Headquarters or in a thread", () => {
    expect(line([group(1, { retrying })])).toContain(again);
    expect(line([group(1), group(2, { retrying })])).toContain(again);
  });

  it("says what waits for the boss before a retry", () => {
    const asks = { 2: [{ id: 5, text: "Which price?" } as Message] };
    expect(line([group(1), group(2, { waiting: 1, retrying })], asks)).toBe("Which price?");
    expect(line([group(1), group(2, { waiting: 1 })])).not.toBe(free);
  });

  it("does not say it while somebody works or failed", () => {
    expect(line([group(1, { at_work: ["mei"] })])).not.toBe(free);
    expect(line([group(1, { failed: ["mei"] })])).not.toBe(free);
  });
});
