// The i18n contracts that are easy to break and hard to see: which locale a tag lands on, the newest
// language request winning, errors and notices said in the language in use, old notices recognised.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// the OS answers slowly, as tauri-plugin-os can (inTauri is read when the module loads)
let osLocale = "zh-CN";
vi.mock("@tauri-apps/plugin-os", () => ({
  locale: () =>
    new Promise<string>((done) => {
      setTimeout(() => done(osLocale), 40);
    }),
}));
(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};

const { default: i18n, initI18n, matchLocale, setLocalePref } = await import("./index");
const { ApiError } = await import("../lib/api");
const { noticeDetail, noticeOf, noticeText } = await import("../lib/notice");

beforeAll(() => initI18n("en"));
afterAll(() => vi.restoreAllMocks());

describe("matchLocale", () => {
  it.each([
    ["zh-CN", "zh-CN"],
    ["zh", "zh-CN"],
    ["zh-Hans-SG", "zh-CN"],
    // no Traditional Chinese yet: the other Chinese
    ["zh-Hant-TW", "zh-CN"],
    ["zh-HK", "zh-CN"],
    ["en-GB", "en"],
    ["ja-JP", "en"],
    ["", "en"],
    ["not a tag", "en"],
  ])("%s → %s", (tag, want) => expect(matchLocale(tag)).toBe(want));
});

describe("setLocalePref", () => {
  it("a slow OS lookup does not undo a choice made after it", async () => {
    osLocale = "zh-CN";
    const system = setLocalePref("system");
    await setLocalePref("en");
    await system;
    await new Promise<void>((done) => {
      setTimeout(done, 80);
    });
    expect(i18n.language).toBe("en");
  });

  it("follows the OS when that is the choice", async () => {
    osLocale = "zh-Hans-CN";
    await setLocalePref("system");
    expect(i18n.language).toBe("zh-CN");
    await setLocalePref("en");
  });
});

describe("ApiError", () => {
  it("says a known code in the language in use, at the moment it is read", async () => {
    const e = new ApiError("member_name_taken", { name: "kai" }, "there already is a member named kai");
    expect(e.message).toBe("There already is a member named kai.");
    await setLocalePref("zh-CN");
    expect(e.message).toBe("已经有叫 kai 的成员了。");
    await setLocalePref("en");
  });

  it("keeps the daemon's text for a code it does not know", () => {
    expect(new ApiError("brand_new_code", {}, "raw text").message).toBe("raw text");
    expect(ApiError.from("plain body").message).toBe("plain body");
  });
});

describe("notices", () => {
  it("reads a coded notice and an old Chinese one the same way", () => {
    const coded = noticeOf({
      text: "lead added kai (codex · gpt-6): frontend",
      meta: {
        code: "member_joined",
        params: { by: "lead", member: "kai", engine: "codex", model: "gpt-6", role: "frontend" },
      },
    });
    const old = noticeOf({ text: "lead 把 kai（codex, gpt-6）加入了群：frontend", meta: null });
    expect(old).toEqual(coded);
    expect(noticeText({ text: "", meta: coded })).toBe("lead added kai (codex · gpt-6): frontend");
  });

  it("does not take a failed turn that quotes the pause wording for a pause", () => {
    const n = noticeOf({
      text: "ops 这一轮失败了：exit 1: 连续互相叫醒 3 次。发给它的消息还在，给它发消息或在成员页重试即可继续。",
      meta: null,
    });
    expect(n?.code).toBe("turn_failed");
  });

  it("says a wake-up in one line and keeps its note for the detail", () => {
    const note = "#card-138: take sample 2 with C:/tmp/memsample.ps1 -> s2.json, then verdict to @lead";
    const wake = { code: "wake_time", params: { member: "vic", id: 1, note, set: "15:04", due: "15:09", late: null } };
    expect(noticeText({ text: "", meta: wake })).toBe("vic resumed #card-138 on schedule");
    expect(noticeDetail(noticeOf({ text: "", meta: wake }))).toContain(note);
    const plain = { ...wake, params: { ...wake.params, note: "check the build" } };
    expect(noticeText({ text: "", meta: plain })).toBe("vic resumed on schedule");
    expect(noticeDetail(noticeOf({ text: "", meta: { code: "reloaded", params: { member: "vic" } } }))).toBeNull();
  });

  it("counts what nobody watches any more in the line and names it in the detail", () => {
    const watches = ["PRINT log", "printer state"];
    const left = { code: "watches_on_dismiss", params: { member: "vera", watches } };
    expect(noticeText({ text: "", meta: left })).toBe("Since vera left, nobody watches 2 things");
    expect(noticeDetail(noticeOf({ text: "", meta: left }))).toContain("PRINT log; printer state");
    const params = { by: "lead", thread: 3, title: "Printer days", result: null };
    const closed = { code: "thread_closed", params: { ...params, watches } };
    expect(noticeText({ text: "", meta: closed })).not.toContain("PRINT log");
    expect(noticeDetail(noticeOf({ text: "", meta: closed }))).toContain("PRINT log; printer state");
    expect(noticeDetail(noticeOf({ text: "", meta: { ...closed, params } }))).toBeNull();
  });

  it("quotes a notice in a card's detail as the chat says it", async () => {
    const { relatedText } = await import("../features/tasks/stage");
    const { previewText } = await import("../lib/format");
    const meta = { code: "card_ready", params: { done: 162, card: 168, title: "Settings", member: "otto" } };
    const m = {
      id: 1,
      group_id: 1,
      sender: "system",
      kind: "system" as const,
      text: "#162 is done: raw",
      mentions: [],
      reply_to: null,
      attachments: [],
      meta,
      created_at: "",
    };
    expect(relatedText(m)).toBe(noticeText(m));
    expect(relatedText(m)).not.toContain("raw");
    const chat = { ...m, kind: "chat" as const, sender: "lead", meta: null, text: "start #card-168" };
    expect(relatedText(chat)).toBe(previewText(chat));
  });

  it("localizes a library collision and a batch move in both languages", async () => {
    const name = "设计/发布.md";
    const error = ApiError.from(
      JSON.stringify({ code: "library_destination_exists", params: { name }, error: "destination already exists" }),
    );
    const move = { text: "", meta: { code: "library_moved_to", params: { by: "boss", count: 2, folder: "设计" } } };
    expect(noticeText(move)).toBe("You moved 2 documents to 设计");
    expect(error.message).toContain("The destination already contains “设计/发布.md”");
    await setLocalePref("zh-CN");
    try {
      expect(noticeText(move)).toBe("你 移动了 2 篇文档到“设计”");
      expect(error.message).toBe("目标位置已有“设计/发布.md”。请换个名称或文件夹。");
    } finally {
      await setLocalePref("en");
    }
  });

  it("shows an unknown notice as written", () => {
    expect(noticeText({ text: "something new", meta: { code: "later_code", params: {} } })).toBe("something new");
  });
});
