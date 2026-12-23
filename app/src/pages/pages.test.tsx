// @vitest-environment happy-dom
import type { Comment, Post as PostRow, Request as CoreRequest, Sync } from "@quattro/contract";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import postFixture from "../../../contract/fixtures/post.json";
import { Connection } from "../connection.ts";
import { clearDraft, postDraftKey, replyDraftKey, startDraftKey } from "../drafts.ts";
import { bossFace, getText, RuntimeProvider, Store } from "../hooks.tsx";
import { Home } from "./Home.tsx";
import { Post } from "./Post.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setTextareaValue(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for condition");
}

/** Tiny in-memory core transport for happy-dom page tests (real fake-core E2E runs in app/scripts/layout). */
function createMockTransport(store: Store, opts: { refuseFirst?: boolean } = {}) {
  let rev = 1000;
  let nextPostId = 50;
  let nextPostN = 200;
  let nextCommentId = 50;
  let refusedOnce = false;
  const sent: CoreRequest[] = [];

  const mockFetch: typeof fetch = async (_url, init) => {
    const req = JSON.parse(String(init?.body ?? "{}")) as CoreRequest;
    sent.push(req);
    if (opts.refuseFirst && !refusedOnce) {
      refusedOnce = true;
      return new Response(JSON.stringify({ code: "invalid", message: "bad input" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    rev += 1;
    const now = Date.now();
    if (req.do === "post") {
      const id = nextPostId++;
      const n = nextPostN++;
      const post: PostRow = {
        id,
        rev,
        key: req.key,
        project: req.project,
        n,
        title: req.body.trim().split("\n")[0],
        section: "提问",
        body: req.body,
        author: null,
        moderator: 13,
        state: "done",
        result: "假后台已经回答",
        last: { by: 13, text: "假后台已经回答" },
        working: [],
        work: [],
        origin: null,
        joined: null,
        news: false,
        seen_at: null,
        created_at: now,
        active_at: now,
      };
      store.applySync({
        db: "fixture",
        rev,
        reset: false,
        post: null,
        rows: { project: [], member: [], post: [post], comment: [], work: [], question: [], session: [] },
      });
      return new Response(JSON.stringify({ rev, id }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (req.do === "say") {
      const id = nextCommentId++;
      const comment: Comment = {
        id,
        rev,
        key: req.key,
        post: req.post,
        parent: req.parent,
        author: null,
        body: req.body,
        created_at: now,
      };
      store.applySync({
        db: "fixture",
        rev,
        reset: false,
        post: req.post,
        rows: { project: [], member: [], post: [], comment: [comment], work: [], question: [], session: [] },
      });
      return new Response(JSON.stringify({ rev, id }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ code: "invalid", message: "unsupported" }), { status: 400 });
  };

  class InstantSocket {
    static OPEN = 1;
    readyState = 1;
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor() {
      queueMicrotask(() => this.onopen?.());
    }
    send() {}
    close() {
      this.readyState = 3;
    }
  }

  const connection = new Connection(store, {
    resolveTarget: async () => ({ url: "http://127.0.0.1:47700", token: "fake" }),
    fetch: mockFetch,
    WebSocket: InstantSocket as unknown as typeof globalThis.WebSocket,
  });
  connection.start();
  return { connection, sent };
}

describe("Home and Post pages", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    localStorage.clear();
    window.history.replaceState(null, "", "/1");
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it("renders Home groups (进行中 / 已解决), moderator lights, working faces, and solved 'more' fold", async () => {
    const store = new Store();
    const base = structuredClone(postFixture) as Sync;
    for (let i = 0; i < 10; i++) {
      const id = 100 + i;
      base.rows.post.push({
        id,
        rev: 100 + i,
        key: `done-${id}`,
        project: 1,
        n: 200 + i,
        title: `已解决的旧帖 ${i + 1}`,
        section: "功能",
        body: `旧帖正文 ${i + 1}`,
        author: null,
        moderator: 13,
        state: "done",
        result: `结论 ${i + 1}`,
        last: { by: 13, text: `结论 ${i + 1}` },
        working: [],
        work: [],
        origin: null,
        joined: null,
        news: false,
        seen_at: null,
        created_at: 1797900000000 - i * 60000,
        active_at: 1797900000000 - i * 60000,
      });
    }
    store.applySync(base);
    const { connection } = createMockTransport(store);

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Home projectId={1} />
        </RuntimeProvider>,
      );
    });

    const doingGroup = host.querySelector('section[data-tone="doing"]');
    const doneGroup = host.querySelector('section[data-tone="done"]');
    expect(doingGroup).not.toBeNull();
    expect(doneGroup).not.toBeNull();
    expect(doingGroup!.querySelectorAll("button[data-tone='doing']").length).toBe(7);
    expect(doneGroup!.querySelectorAll("button[data-tone='done']").length).toBe(10);

    // Moderator avatar light on done post is "done"; doing post with working members is "work", without is "rest"
    const firstDone = doneGroup!.querySelector("button[data-tone='done']")!;
    expect(firstDone.querySelector('[role="img"]')?.getAttribute("data-light")).toBe("done");
    const doingRows = [...doingGroup!.querySelectorAll("button[data-tone='doing']")];
    const withWorking = doingRows.find((el) => el.textContent?.includes("复杂表格里"))!;
    const withoutWorking = doingRows.find((el) => el.textContent?.includes("搜索结果点进去"))!;
    expect(withWorking.querySelector('[role="img"]')?.getAttribute("data-light")).toBe("work");
    expect(withoutWorking.querySelector('[role="img"]')?.getAttribute("data-light")).toBe("rest");

    // Clicking "more" reveals all 12 done posts
    const moreBtn = doneGroup!.querySelector('button[data-tone="plain"]') as HTMLButtonElement;
    expect(moreBtn).not.toBeNull();
    await act(async () => {
      moreBtn.click();
    });
    expect(doneGroup!.querySelectorAll("button[data-tone='done']").length).toBe(12);
  });

  it("posts from Home, guards IME and Shift+Enter, handles solved state, and retries refused writes", async () => {
    const store = new Store();
    store.applySync(structuredClone(postFixture) as Sync);
    const { connection, sent } = createMockTransport(store, { refuseFirst: true });
    clearDraft(startDraftKey(1));

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Home projectId={1} />
        </RuntimeProvider>,
      );
    });

    const ta = host.querySelector('[data-writer="start"] textarea') as HTMLTextAreaElement;
    await act(async () => {
      setTextareaValue(ta, "新版帖子测试问题");
    });

    // Shift+Enter and IME composition must NOT send
    await act(async () => {
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }));
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    });
    expect(sent.length).toBe(0);
    expect(ta.value).toBe("新版帖子测试问题");

    // Plain Enter sends; first call is refused and shows error row in 进行中
    await act(async () => {
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const t = getText();
    await waitFor(() => store.getPendingPosts(1).some((p) => p.error !== null));
    const failedRow = host.querySelector('section[data-tone="doing"] button[data-tone="doing"]') as HTMLButtonElement;
    expect(failedRow.textContent).toContain(t.post.retry);

    // Clicking the failed row retries with the same key and succeeds as solved
    await act(async () => {
      failedRow.click();
    });
    await waitFor(() => store.getProjectPostIds(1).done.some((id) => store.getPost(id)?.body === "新版帖子测试问题"));
    expect(sent.length).toBe(2);
    expect(sent[0].key).toBe(sent[1].key);
  });

  it("renders Post tree, @mentions, sidebar, live now line, inline reply (Escape & Enter), and #c<id> jump highlight", async () => {
    const store = new Store();
    store.applySync(structuredClone(postFixture) as Sync);
    const { connection, sent } = createMockTransport(store);
    clearDraft(postDraftKey(1));
    clearDraft(replyDraftKey(1, 4));

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={9} />
        </RuntimeProvider>,
      );
    });
    await act(async () => {
      store.applyNow({ session: 2, text: "正在改设置里的提示" });
    });

    const t = getText();
    // Header, Markdown @boss -> @<boss>, nested tree #c1..#c12, and live now on stella's leaf comment #c12
    expect(host.querySelector("h1")?.textContent).toBe("微信也能看到远程电脑");
    expect(host.querySelector("#c6 [data-you='true']")?.textContent).toBe(`@${t.boss}`);
    expect(host.querySelector("#c12")?.textContent).toContain("正在改设置里的提示");

    // Next frame highlights #c9
    await waitFor(() => host.querySelector("#c9")?.getAttribute("data-lit") === "true");

    // Sidebar lists moderator vic + working stella with live now
    const aside = host.querySelector("aside")!;
    expect(aside.textContent).toContain("vic");
    expect(aside.textContent).toContain(t.moderator);
    expect(aside.textContent).toContain("正在改设置里的提示");

    // Click reply on #c4, press Escape -> closes inline writer
    const replyBtn = host.querySelector("#c4 button") as HTMLButtonElement;
    await act(async () => {
      replyBtn.click();
    });
    const replyTa = host.querySelector('[data-writer="reply"] textarea') as HTMLTextAreaElement;
    expect(replyTa).not.toBeNull();
    await act(async () => {
      replyTa.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('[data-writer="reply"]')).toBeNull();

    // Re-open reply on #c4 and send via Enter
    await act(async () => {
      replyBtn.click();
    });
    const replyTa2 = host.querySelector('[data-writer="reply"] textarea') as HTMLTextAreaElement;
    await act(async () => {
      setTextareaValue(replyTa2, "我支持方案 A");
    });
    await act(async () => {
      replyTa2.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(host.querySelector('[data-writer="reply"]')).toBeNull();

    await waitFor(() => store.getChildCommentIds(1, 4).some((id) => store.getComment(id)?.body === "我支持方案 A"));
    expect(sent[0]).toMatchObject({ do: "say", post: 1, parent: 4, body: "我支持方案 A" });
  });

  it("folds a 600-comment post initially and unfolds ancestor chain when jumping to an old #c<id>", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    const comments: Comment[] = [];
    let id = 1;
    for (let r = 0; r < 60; r++) {
      const rootId = id++;
      comments.push({
        id: rootId,
        rev: 100 + rootId,
        key: `big-${rootId}`,
        post: 1,
        parent: null,
        author: 7,
        body: `线程 ${r + 1} 根评论`,
        created_at: 1798000000000 + rootId * 1000,
      });
      let parent = rootId;
      for (let d = 0; d < 9; d++) {
        const cid = id++;
        comments.push({
          id: cid,
          rev: 100 + cid,
          key: `big-${cid}`,
          post: 1,
          parent,
          author: d % 2 === 0 ? 4 : null,
          body: `线程 ${r + 1} 第 ${d + 1} 层回复`,
          created_at: 1798000000000 + cid * 1000,
        });
        parent = cid;
      }
    }
    sync.rows.comment = comments;
    sync.rev = 1000;
    store.applySync(sync);
    const { connection } = createMockTransport(store);

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });
    const initialRendered = host.querySelectorAll("article[id^='c']").length;
    expect(initialRendered).toBeGreaterThan(0);
    expect(initialRendered).toBeLessThanOrEqual(210);
    expect(host.querySelector("#c5")).toBeNull();

    // Jumping to #c5 unfolds its ancestor chain (#c1..#c5)
    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={5} />
        </RuntimeProvider>,
      );
    });
    await waitFor(() => host.querySelector("#c5") !== null);
    expect(host.querySelector("#c1")).not.toBeNull();
    expect(host.querySelector("#c5")).not.toBeNull();
  });

  it("maps default English section names in Chinese UI and keeps English/custom names as-is", () => {
    const zh = getText("zh");
    expect(zh.sectionName("Feature")).toBe("功能");
    expect(zh.sectionName("Issue")).toBe("问题");
    expect(zh.sectionName("Design")).toBe("设计");
    expect(zh.sectionName("Discussion")).toBe("讨论");
    expect(zh.sectionName("Question")).toBe("提问");
    expect(zh.sectionName("Release")).toBe("Release");
    expect(zh.sectionName("功能")).toBe("功能");
    expect(zh.post.meta(12, "14:02", "Feature")).toContain("功能");
    expect(zh.post.failedWith("timeout")).toBe("失败：timeout");
    expect(zh.rail.projects).toBe("本机");
    expect(zh.home.send).toBe("发帖");
    expect(zh.post.back).toBe("帖子");
    expect(zh.post.members).toBe("在这个帖子里");

    const en = getText("en");
    expect(en.sectionName("Feature")).toBe("Feature");
    expect(en.sectionName("Issue")).toBe("Issue");
    expect(en.sectionName("Custom")).toBe("Custom");
    expect(en.post.meta(12, "14:02", "Issue")).toContain("Issue");
    expect(en.post.failedWith("timeout")).toBe("Failed: timeout");
    expect(bossFace(en).light).toBe("done");
  });

  it("jumps to #c<id> only once and does not scroll back when new comments arrive", async () => {
    const store = new Store();
    store.applySync(structuredClone(postFixture) as Sync);
    const { connection } = createMockTransport(store);
    const scrollSpy = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});

    try {
      await act(async () => {
        root.render(
          <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
            <Post projectId={1} postN={112} commentId={9} />
          </RuntimeProvider>,
        );
      });
      await waitFor(() => host.querySelector("#c9")?.getAttribute("data-lit") === "true");
      const callsAfterJump = scrollSpy.mock.calls.length;
      expect(callsAfterJump).toBeGreaterThan(0);

      // New comment arrives while URL still carries #c9: must NOT re-scroll to #c9
      await act(async () => {
        store.applySync({
          db: "fixture",
          rev: 99,
          reset: false,
          post: 1,
          rows: {
            project: [],
            member: [],
            post: [],
            comment: [
              {
                id: 14,
                rev: 99,
                key: "c14",
                post: 1,
                parent: null,
                author: 7,
                body: "新来的评论",
                created_at: 1798013500000,
              },
            ],
            work: [],
            question: [],
            session: [],
          },
        });
      });
      await new Promise((r) => setTimeout(r, 40));
      expect(host.querySelector("#c14")).not.toBeNull();
      expect(scrollSpy.mock.calls.length).toBe(callsAfterJump);
    } finally {
      scrollSpy.mockRestore();
    }
  });

  it("keeps deep new replies inside old folded branches visible and never collapses open branches", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    const comments: Comment[] = [];
    let id = 1;
    for (let r = 0; r < 60; r++) {
      const rootId = id++;
      comments.push({
        id: rootId,
        rev: 100 + rootId,
        key: `old-${rootId}`,
        post: 1,
        parent: null,
        author: 7,
        body: `旧根 ${r + 1}`,
        created_at: 1798000000000 + rootId * 1000,
      });
      let parent = rootId;
      for (let d = 0; d < 9; d++) {
        const cid = id++;
        comments.push({
          id: cid,
          rev: 100 + cid,
          key: `old-${cid}`,
          post: 1,
          parent,
          author: 4,
          body: `旧回复 ${cid}`,
          created_at: 1798000000000 + cid * 1000,
        });
        parent = cid;
      }
    }
    // New reply #601 nested deep under #10 (inside oldest root #1)
    comments.push({
      id: 601,
      rev: 701,
      key: "old-601",
      post: 1,
      parent: 10,
      author: 7,
      body: "旧分支里的最新答复",
      created_at: 1798000701000,
    });
    sync.rows.comment = comments;
    sync.rev = 701;
    store.applySync(sync);
    const { connection } = createMockTransport(store);

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });

    // Reopen shows #601 and its ancestor chain #1..#10, plus newest #522..#600, while unrelated old #11 stays folded
    expect(host.querySelector("#c601")).not.toBeNull();
    expect(host.querySelector("#c1")).not.toBeNull();
    expect(host.querySelector("#c10")).not.toBeNull();
    expect(host.querySelector("#c522")).not.toBeNull();
    expect(host.querySelector("#c14")).toBeNull();

    // Another new reply #602 arrives in old root #11 (under #20): opens #11..#20..#602 without closing #522
    await act(async () => {
      store.applySync({
        db: "fixture",
        rev: 702,
        reset: false,
        post: 1,
        rows: {
          project: [],
          member: [],
          post: [],
          comment: [
            {
              id: 602,
              rev: 702,
              key: "old-602",
              post: 1,
              parent: 20,
              author: 7,
              body: "第二条旧分支追问",
              created_at: 1798000702000,
            },
          ],
          work: [],
          question: [],
          session: [],
        },
      });
    });
    expect(host.querySelector("#c602")).not.toBeNull();
    expect(host.querySelector("#c14")).not.toBeNull();
    expect(host.querySelector("#c522")).not.toBeNull();
  });

  it("shows a working member's live now line only on their single latest comment", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    // Add two more unanswered comments by working member stella (author 4)
    sync.rows.comment.push(
      {
        id: 14,
        rev: 50,
        key: "c14",
        post: 1,
        parent: null,
        author: 4,
        body: "stella 的第二条末端评论",
        created_at: 1798013100000,
      },
      {
        id: 15,
        rev: 51,
        key: "c15",
        post: 1,
        parent: null,
        author: 4,
        body: "stella 的最新评论",
        created_at: 1798013200000,
      },
    );
    sync.rev = 51;
    store.applySync(sync);
    const { connection } = createMockTransport(store);

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });
    await act(async () => {
      store.applyNow({ session: 2, text: "正在改设置里的提示" });
    });

    expect(host.querySelector("#c12")?.textContent).not.toContain("正在改设置里的提示");
    expect(host.querySelector("#c14")?.textContent).not.toContain("正在改设置里的提示");
    expect(host.querySelector("#c15")?.textContent).toContain("正在改设置里的提示");
  });
});
