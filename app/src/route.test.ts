import { type WorkState } from "@quattro/contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { clearDraft, postDraftKey, readDraft, replyDraftKey, startDraftKey, writeDraft } from "./drafts.ts";
import { appendFilesToBody, formatFileMarkdown, isImageName, parseQuattroFileUrl, pathsText } from "./files.ts";
import {
  _resetRouteForTests,
  formatRoute,
  getEntryKey,
  getJumpSeq,
  getNavKind,
  getOpenWorks,
  getRoute,
  getSavedScroll,
  leavePost,
  openMembers,
  openPost,
  openProject,
  openSettings,
  parseRoute,
  saveCurrentScroll,
  setOpenWorks,
  subscribeJump,
} from "./route.ts";
import { getText } from "./text.ts";

/** Simulates a browser Back/Forward jump to a previously seen history entry. */
function popTo(url: string, qKey: string) {
  window.history.replaceState({ qKey }, "", url);
  window.dispatchEvent(new PopStateEvent("popstate", { state: { qKey } }));
}

describe("route, jumps, and history state", () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = "";
    _resetRouteForTests({ page: "empty" });
  });

  it("parses and formats project, post, and comment routes", () => {
    expect(parseRoute("/")).toEqual({ page: "empty" });
    expect(parseRoute("/3")).toEqual({ page: "home", project: 3 });
    expect(parseRoute("/3/112")).toEqual({ page: "post", project: 3, postN: 112, comment: null });
    expect(parseRoute("/3/112", "#c42")).toEqual({ page: "post", project: 3, postN: 112, comment: 42 });
    expect(parseRoute("/abc/12")).toEqual({ page: "empty" });

    expect(formatRoute({ page: "empty" })).toBe("/");
    expect(formatRoute({ page: "home", project: 3 })).toBe("/3");
    expect(formatRoute({ page: "post", project: 3, postN: 112, comment: null })).toBe("/3/112");
    expect(formatRoute({ page: "post", project: 3, postN: 112, comment: 42 })).toBe("/3/112#c42");
  });

  it("navigates to #c<id> from anywhere and re-lights the same address without duplicating history", () => {
    openProject(1);
    expect(getRoute()).toEqual({ page: "home", project: 1 });
    expect(getJumpSeq()).toBe(0);

    let jumpEvents = 0;
    const unsub = subscribeJump(() => jumpEvents++);

    openPost(1, 112, 9);
    expect(getRoute()).toEqual({ page: "post", project: 1, postN: 112, comment: 9 });
    expect(window.location.pathname).toBe("/1/112");
    expect(window.location.hash).toBe("#c9");
    const firstSeq = getJumpSeq();
    const entryBefore = getEntryKey();
    expect(firstSeq).toBe(1);

    // Jumping to the exact same `#c9` again lights it again (higher seq) on the same history entry.
    openPost(1, 112, 9);
    expect(getEntryKey()).toBe(entryBefore);
    expect(getJumpSeq()).toBe(firstSeq + 1);
    expect(jumpEvents).toBeGreaterThanOrEqual(2);

    unsub();
  });

  it("restores scroll position and open pieces on Back/Forward in memory only", () => {
    // Entry 1: Home at scroll 120
    openProject(1);
    const homeKey = getEntryKey();
    saveCurrentScroll(120);

    // Entry 2: Post #10 with piece #21 open, scrolled to 440
    openPost(1, 10);
    const postEntryKey = getEntryKey();
    expect(getOpenWorks(10)).toBeUndefined();
    setOpenWorks(10, new Set([21]));
    expect([...(getOpenWorks(10) ?? [])]).toEqual([21]);
    saveCurrentScroll(440);

    // Entry 3: Jump to piece #22 inside the same post — starts with #21 open, then opens #22 too.
    openPost(1, 10, 22);
    const jumpEntryKey = getEntryKey();
    expect(jumpEntryKey).not.toBe(postEntryKey);
    expect(getJumpSeq()).toBeGreaterThan(0);
    expect([...(getOpenWorks(10) ?? [])]).toEqual([21]);
    setOpenWorks(10, (prev) => new Set([...(prev ?? []), 22]));
    expect([...(getOpenWorks(10) ?? [])].sort()).toEqual([21, 22]);
    saveCurrentScroll(910);

    // Back to Entry 2: restores open pieces ({21} only), saved scroll (440), and clears jumpSeq.
    popTo("/1/10", postEntryKey);
    expect(getNavKind()).toBe("pop");
    expect(getJumpSeq()).toBe(0);
    expect(getSavedScroll()).toBe(440);
    expect([...(getOpenWorks(10) ?? [])]).toEqual([21]);

    // Back to Entry 1: restores Home scroll (120).
    popTo("/1", homeKey);
    expect(getRoute()).toEqual({ page: "home", project: 1 });
    expect(getSavedScroll()).toBe(120);

    // Forward to Entry 3: restores {21, 22}, scroll 910, and does NOT re-trigger jumpSeq.
    popTo("/1/10#c22", jumpEntryKey);
    expect(getRoute()).toEqual({ page: "post", project: 1, postN: 10, comment: 22 });
    expect(getNavKind()).toBe("pop");
    expect(getJumpSeq()).toBe(0);
    expect(getSavedScroll()).toBe(910);
    expect([...(getOpenWorks(10) ?? [])].sort()).toEqual([21, 22]);

    // Clicking `#c22` explicitly again after Back/Forward re-lights it.
    openPost(1, 10, 22);
    expect(getJumpSeq()).toBeGreaterThan(0);

    // In memory only: nothing written to localStorage.
    expect(localStorage.length).toBe(0);
  });

  it("captures `[data-scroll]` scrollTop automatically before navigating", () => {
    const scroller = document.createElement("div");
    scroller.setAttribute("data-scroll", "");
    document.body.appendChild(scroller);

    openPost(1, 5);
    const key1 = getEntryKey();
    scroller.scrollTop = 360;

    openPost(1, 6);
    expect(getSavedScroll(key1)).toBe(360);
  });

  it("leavePost uses history.back() when coming from that project's Home, else opens Home", () => {
    const backSpy = vi.spyOn(window.history, "back").mockImplementation(() => {});
    try {
      // Came from Home of project 1 -> leavePost(1) goes back so Home keeps its scroll.
      openProject(1);
      saveCurrentScroll(280);
      openPost(1, 7);
      const post7Key = getEntryKey();
      const post7State = window.history.state as { qKey: string; prevHome?: number };
      expect(post7State.prevHome).toBe(1);

      leavePost(1);
      expect(backSpy).toHaveBeenCalledTimes(1);

      // Jumping to `#c12` inside the post pushes a non-Home predecessor; leavePost(1) pushes Home.
      openPost(1, 7, 12);
      leavePost(1);
      expect(backSpy).toHaveBeenCalledTimes(1);
      expect(getRoute()).toEqual({ page: "home", project: 1 });

      // Returning via Back to post 7 still remembers prevHome=1 in its state.
      window.history.replaceState(post7State, "", "/1/7");
      window.dispatchEvent(new PopStateEvent("popstate", { state: post7State }));
      expect(getEntryKey()).toBe(post7Key);
      leavePost(1);
      expect(backSpy).toHaveBeenCalledTimes(2);

      // Coming from another project's Home or direct entry opens project 1's Home instead of back().
      openProject(2);
      openPost(1, 8);
      leavePost(1);
      expect(backSpy).toHaveBeenCalledTimes(2);
      expect(getRoute()).toEqual({ page: "home", project: 1 });

      _resetRouteForTests({ page: "post", project: 1, postN: 9, comment: null });
      leavePost(1);
      expect(backSpy).toHaveBeenCalledTimes(2);
      expect(getRoute()).toEqual({ page: "home", project: 1 });
    } finally {
      backSpy.mockRestore();
    }
  });

  it("uses unique UUID history keys so reload never collides with pre-reload entries", () => {
    const keyA = getEntryKey();
    _resetRouteForTests({ page: "empty" });
    const keyB = getEntryKey();
    expect(keyA).not.toBe(keyB);
    expect(keyA).not.toBe("e1");
    expect(keyB).not.toBe("e1");
  });

  it("preserves query parameters (?url=...&token=...) across replaceState and pushState", () => {
    window.history.replaceState(null, "", "/?url=http%3A%2F%2F127.0.0.1%3A47700&token=fake");
    _resetRouteForTests({ page: "empty" });
    expect(window.location.search).toBe("?url=http%3A%2F%2F127.0.0.1%3A47700&token=fake");

    openProject(1);
    expect(window.location.pathname).toBe("/1");
    expect(window.location.search).toBe("?url=http%3A%2F%2F127.0.0.1%3A47700&token=fake");

    openPost(1, 5, 12);
    expect(window.location.pathname).toBe("/1/5");
    expect(window.location.search).toBe("?url=http%3A%2F%2F127.0.0.1%3A47700&token=fake");
    expect(window.location.hash).toBe("#c12");

    // Reset query string for subsequent tests.
    window.history.replaceState(null, "", "/");
  });

  it("parses, formats, and navigates to members and settings addresses", () => {
    expect(parseRoute("/3/members")).toEqual({ page: "members", project: 3, member: null });
    expect(parseRoute("/3/members/17")).toEqual({ page: "members", project: 3, member: 17 });
    expect(parseRoute("/settings")).toEqual({ page: "settings" });

    expect(formatRoute({ page: "members", project: 3, member: null })).toBe("/3/members");
    expect(formatRoute({ page: "members", project: 3, member: 17 })).toBe("/3/members/17");
    expect(formatRoute({ page: "settings" })).toBe("/settings");

    openMembers(2, 9);
    expect(getRoute()).toEqual({ page: "members", project: 2, member: 9 });
    expect(window.location.pathname).toBe("/2/members/9");

    openMembers(2, null, { replace: true });
    expect(getRoute()).toEqual({ page: "members", project: 2, member: null });
    expect(window.location.pathname).toBe("/2/members");

    openSettings();
    expect(getRoute()).toEqual({ page: "settings" });
    expect(window.location.pathname).toBe("/settings");
  });

  it("bounds in-memory history entry maps so long sessions do not grow without limit", () => {
    openProject(1);
    const firstKey = getEntryKey();
    saveCurrentScroll(111);
    setOpenWorks(1, new Set([10]));

    for (let i = 1; i <= 150; i++) {
      openPost(1, i);
      saveCurrentScroll(i * 10);
      setOpenWorks(i, new Set([i]));
    }
    const lastKey = getEntryKey();

    // Oldest unreachable entries are evicted; recent and current entries stay intact.
    expect(getSavedScroll(firstKey)).toBeUndefined();
    expect(getOpenWorks(1, firstKey)).toBeUndefined();
    expect(getSavedScroll(lastKey)).toBe(1500);
    expect([...(getOpenWorks(150, lastKey) ?? [])]).toEqual([150]);
  });
});

describe("files helpers", () => {
  it("formats Markdown for images vs files, parses quattro:file URLs, and quotes paths with spaces", () => {
    expect(isImageName("shot.PNG")).toBe(true);
    expect(isImageName("report.pdf")).toBe(false);

    expect(formatFileMarkdown({ id: 5, name: "screen.png" })).toBe("![screen.png](quattro:file/5)");
    expect(formatFileMarkdown({ id: 6, name: "spec [v1]\\draft.pdf" })).toBe("[spec (v1)draft.pdf](quattro:file/6)");

    expect(appendFilesToBody("", [{ id: 5, name: "a.png" }])).toBe("![a.png](quattro:file/5)");
    expect(appendFilesToBody("看下图", [{ id: 5, name: "a.png" }])).toBe("看下图\n\n![a.png](quattro:file/5)");

    expect(parseQuattroFileUrl("quattro:file/42")).toBe(42);
    expect(parseQuattroFileUrl("https://example.com/file/42")).toBeNull();
    expect(parseQuattroFileUrl("quattro:file/0")).toBeNull();

    expect(pathsText(["C:\\a\\b.txt", "C:\\my folder\\shot 1.png"])).toBe('C:\\a\\b.txt "C:\\my folder\\shot 1.png"');
  });
});

describe("drafts", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("persists and clears one draft per project, post, comment, and piece of work", () => {
    const start = startDraftKey(1);
    const post = postDraftKey(12);
    const pieceA = replyDraftKey(12, 34);
    const pieceB = replyDraftKey(12, 35);

    writeDraft(start, "New post draft");
    writeDraft(post, "End reply draft");
    writeDraft(pieceA, "Draft inside piece A");
    writeDraft(pieceB, "Draft inside piece B");

    expect(readDraft(start)).toBe("New post draft");
    expect(readDraft(post)).toBe("End reply draft");
    expect(readDraft(pieceA)).toBe("Draft inside piece A");
    expect(readDraft(pieceB)).toBe("Draft inside piece B");

    clearDraft(pieceA);
    expect(readDraft(pieceA)).toBe("");
    expect(readDraft(pieceB)).toBe("Draft inside piece B");
    expect(readDraft(post)).toBe("End reply draft");
  });
});

describe("text", () => {
  it("uses clock time today, yesterday label, and date for older (with clock in formatDateTime)", () => {
    const zh = getText("zh");
    const en = getText("en");
    const now = new Date(2026, 11, 24, 16, 30).getTime();
    const today = new Date(2026, 11, 24, 16, 2).getTime();
    const yesterday = new Date(2026, 11, 23, 9, 5).getTime();
    const earlier = new Date(2026, 11, 20, 14, 18).getTime();

    expect(zh.formatTime(today, now)).toBe("16:02");
    expect(zh.formatTime(yesterday, now)).toBe("昨天");
    expect(zh.formatTime(earlier, now)).toBe("12月20日");

    expect(zh.formatDateTime(today, now)).toBe("16:02");
    expect(zh.formatDateTime(yesterday, now)).toBe("昨天 09:05");
    expect(zh.formatDateTime(earlier, now)).toBe("12月20日 14:18");

    expect(en.formatTime(today, now)).toBe("16:02");
    expect(en.formatTime(yesterday, now)).toBe("Yesterday");
    expect(en.formatTime(earlier, now)).toBe("Dec 20");
    expect(en.formatDateTime(earlier, now)).toBe("Dec 20 14:18");
  });

  it("provides plain short work copy in Chinese and English", () => {
    const zh = getText("zh");
    const en = getText("en");

    expect(zh.post.progress).toBe("进度");
    expect(zh.post.changes).toBe("改动");
    expect(zh.work.replyPlaceholder).toBe("回复这件事");
    expect(zh.work.who("kai", [], false)).toBe("kai 来做");
    expect(zh.work.who("kai", [], true)).toBe("kai 做的");
    expect(zh.work.who("stella", ["rex"], false)).toBe("stella 来做，rex 帮看");
    expect(zh.work.who("stella", ["rex", "vic"], true)).toBe("stella 做的，rex、vic 帮看");
    expect(zh.work.stage).toEqual({
      waiting: "等待",
      asking: "等你",
      doing: "正在做",
      review: "待合并",
      done: "做完",
    });
    expect(zh.work.waitingFor(["后台部分", "界面部分"])).toBe("等 后台部分、界面部分");
    expect(zh.work.waitingFor([])).toBe("等待前置完成");
    expect(zh.work.files(3)).toBe("3 个文件");
    expect(zh.work.beadsLabel([])).toBe("暂无进度");
    expect(zh.work.beadsLabel(["done", "done"])).toBe("2 件事，全部已完成");
    expect(zh.work.beadsLabel(["done", "doing", "doing", "waiting"] satisfies WorkState[])).toBe(
      "4 件事：1 做完，2 正在做，1 等待",
    );

    expect(en.post.progress).toBe("Progress");
    expect(en.post.changes).toBe("Changes");
    expect(en.post.moreReplies(1)).toBe("Show 1 more reply");
    expect(en.post.moreReplies(2)).toBe("Show 2 more replies");
    expect(en.work.replyPlaceholder).toBe("Reply to this piece");
    expect(en.work.who("kai", [], false)).toBe("kai");
    expect(en.work.who("kai", [], true)).toBe("Done by kai");
    expect(en.work.who("stella", ["rex"], false)).toBe("stella · rex helping");
    expect(en.work.who("stella", ["rex"], true)).toBe("Done by stella · rex helped");
    expect(en.work.stage).toEqual({
      waiting: "Waiting",
      asking: "Waiting for you",
      doing: "In progress",
      review: "Ready to merge",
      done: "Done",
    });
    expect(en.work.waitingFor(["Backend", "UI"])).toBe("Waiting on Backend, UI");
    expect(en.work.waitingFor([])).toBe("Waiting on earlier work");
    expect(en.work.files(1)).toBe("1 file");
    expect(en.work.files(3)).toBe("3 files");
    expect(en.work.beadsLabel([])).toBe("No work yet");
    expect(en.work.beadsLabel(["done", "done"])).toBe("2 of 2 done");
    expect(en.work.beadsLabel(["done", "review", "doing", "waiting"])).toBe(
      "4 pieces: 1 done, 1 ready to merge, 1 in progress, 1 waiting",
    );
  });
});
