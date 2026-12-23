// @vitest-environment happy-dom
import type { Comment, Post as PostRow, Request as CoreRequest, Sync, Work } from "@quattro/contract";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import postFixture from "../../../contract/fixtures/post.json";
import { Connection } from "../connection.ts";
import { clearDraft, postDraftKey, replyDraftKey, startDraftKey } from "../drafts.ts";
import { bossFace, getText, openPost, RuntimeProvider, Store } from "../hooks.tsx";
import { _resetRouteForTests } from "../route.ts";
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
        section: "Question",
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
        error: null,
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
    _resetRouteForTests({ page: "home", project: 1 });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it("renders Home groups (进行中 / 已解决), moderator lights, working faces, beads, and solved 'more' fold", async () => {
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
        section: "Feature",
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
        error: null,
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

    // Progress beads appear for split posts (#112 has 5 beads: done, done, doing, doing, waiting) and are omitted for unsplit posts (#110)
    const post112Row = doingRows.find((el) => el.textContent?.includes("微信也能看到远程电脑"))!;
    const beads112 = [...post112Row.querySelectorAll(".beads i")].map((el) => el.getAttribute("data-stage"));
    expect(beads112).toEqual(["done", "done", "asking", "doing", "waiting"]);
    expect(post112Row.querySelector(".beads")?.getAttribute("aria-label")).toBe(
      getText().work.beadsLabel(["done", "done", "asking", "doing", "waiting"]),
    );

    const doneRows = [...doneGroup!.querySelectorAll("button[data-tone='done']")];
    const post110Row = doneRows.find((el) => el.textContent?.includes("微信一条消息最长能发多少字"))!;
    const post98Row = doneRows.find((el) => el.textContent?.includes("提交号和分支名可以直接打开 GitHub"))!;
    expect(post110Row.querySelector(".beads")).toBeNull();
    expect([...post98Row.querySelectorAll(".beads i")].map((el) => el.getAttribute("data-stage"))).toEqual([
      "done",
      "done",
      "done",
      "done",
    ]);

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

    await act(async () => {
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }));
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    });
    expect(sent.length).toBe(0);
    expect(ta.value).toBe("新版帖子测试问题");

    await act(async () => {
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const t = getText();
    await waitFor(() => store.getPendingPosts(1).some((p) => p.error !== null));
    const failedRow = host.querySelector('section[data-tone="doing"] button[data-tone="doing"]') as HTMLButtonElement;
    expect(failedRow.textContent).toContain(t.post.retry);

    await act(async () => {
      failedRow.click();
    });
    await waitFor(() => store.getProjectPostIds(1).done.some((id) => store.getPost(id)?.body === "新版帖子测试问题"));
    expect(sent.length).toBe(2);
    expect(sent[0].key).toBe(sent[1].key);
  });

  it("renders Post #112 pieces (folded & open), sidebar Steps + Change, piece reply writer, and inline reply", async () => {
    const store = new Store();
    store.applySync(structuredClone(postFixture) as Sync);
    const { connection, sent } = createMockTransport(store);
    clearDraft(postDraftKey(1));
    clearDraft(replyDraftKey(1, 7));
    clearDraft(replyDraftKey(1, 4));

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

    const t = getText();
    expect(host.querySelector("h1")?.textContent).toBe("微信也能看到远程电脑");

    // 5 pieces in order: only #7 is open initially (boss wrote #9 in it); #1, #2, #3, #13 are folded
    const workEls = [...host.querySelectorAll("section.work")];
    expect(workEls.length).toBe(5);
    expect(workEls.map((el) => el.getAttribute("data-open"))).toEqual(["false", "false", "false", "true", "false"]);
    expect(workEls.map((el) => el.getAttribute("data-stage"))).toEqual(["done", "done", "asking", "doing", "waiting"]);
    // Folded pieces render nothing inside
    expect(host.querySelector("#c1")).toBeNull();
    expect(host.querySelector("#c3")).toBeNull();
    expect(host.querySelector("#c6")).toBeNull();
    // Open piece #7 renders its tree & live now on stella's leaf #12
    expect(host.querySelector("#c7")).not.toBeNull();
    expect(host.querySelector("#c12")?.textContent).toContain("正在改设置里的提示");
    // Waiting piece #13 lists the titles it waits for
    expect(workEls[4].textContent).toContain("回复时怎么指定电脑");
    expect(workEls[4].textContent).toContain("两台电脑重名怎么办");
    // Owner lights: done -> done, working on piece -> work, waiting/resting -> rest
    expect(workEls[0].querySelector('[role="img"]')?.getAttribute("data-light")).toBe("done");
    expect(workEls[2].querySelector('[role="img"]')?.getAttribute("data-light")).toBe("rest");
    expect(workEls[3].querySelector('[role="img"]')?.getAttribute("data-light")).toBe("work");
    expect(workEls[4].querySelector('[role="img"]')?.getAttribute("data-light")).toBe("rest");

    // Sidebar has people, 5 progress Steps, and total Changes (9 files +286 −41)
    const aside = host.querySelector("aside")!;
    expect(aside.textContent).toContain("vic");
    expect(aside.textContent).toContain(t.moderator);
    expect(aside.textContent).toContain("正在改设置里的提示");
    expect(aside.textContent).toContain(t.post.progress);
    expect(aside.querySelectorAll("button.step").length).toBe(5);
    expect(aside.textContent).toContain(t.post.changes);
    expect(aside.textContent).toContain(t.work.files(9));
    expect(aside.textContent).toContain("+286");
    expect(aside.textContent).toContain("−41");

    // Reply directly to open piece #7 via its reply Writer (answers comment #7)
    const work7Ta = workEls[3].querySelector('[data-writer="reply"] textarea') as HTMLTextAreaElement;
    expect(work7Ta).not.toBeNull();
    await act(async () => {
      setTextareaValue(work7Ta, "编号规则就按这个定");
    });
    await act(async () => {
      work7Ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await waitFor(() =>
      store.getChildCommentIds(1, 7).some((id) => store.getComment(id)?.body === "编号规则就按这个定"),
    );
    expect(sent[0]).toMatchObject({ do: "say", post: 1, parent: 7, body: "编号规则就按这个定" });

    // Click folded piece #3 to open it, check @boss mention in #c6, then test inline reply on #c4
    await act(async () => {
      (workEls[2].querySelector("button") as HTMLButtonElement).click();
    });
    expect(workEls[2].getAttribute("data-open")).toBe("true");
    expect(host.querySelector("#c6 [data-you='true']")?.textContent).toBe(`@${t.boss}`);

    const replyBtn = host.querySelector("#c4 button") as HTMLButtonElement;
    await act(async () => {
      replyBtn.click();
    });
    const inlineTa = host.querySelector('#c4 ~ ul [data-writer="reply"] textarea') as HTMLTextAreaElement;
    expect(inlineTa).not.toBeNull();
    await act(async () => {
      inlineTa.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('#c4 ~ ul [data-writer="reply"]')).toBeNull();

    await act(async () => {
      replyBtn.click();
    });
    const inlineTa2 = host.querySelector('#c4 ~ ul [data-writer="reply"] textarea') as HTMLTextAreaElement;
    await act(async () => {
      setTextareaValue(inlineTa2, "我支持方案 A");
    });
    await act(async () => {
      inlineTa2.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await waitFor(() => store.getChildCommentIds(1, 4).some((id) => store.getComment(id)?.body === "我支持方案 A"));
    expect(sent[1]).toMatchObject({ do: "say", post: 1, parent: 4, body: "我支持方案 A" });
  });

  it("opens a folded piece on `#c<id>` jump, scrolls and lights once, allows folding again, and re-lights on re-jump", async () => {
    const store = new Store();
    store.applySync(structuredClone(postFixture) as Sync);
    const { connection } = createMockTransport(store);
    const scrollSpy = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});

    try {
      // Jump directly to #c4 inside folded piece #3
      _resetRouteForTests({ page: "post", project: 1, postN: 112, comment: 4 });
      await act(async () => {
        root.render(
          <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
            <Post projectId={1} postN={112} commentId={4} />
          </RuntimeProvider>,
        );
      });

      const workEls = [...host.querySelectorAll("section.work")];
      expect(workEls[2].getAttribute("data-open")).toBe("true");
      expect(host.querySelector("#c4")).not.toBeNull();
      await waitFor(() => host.querySelector("#c4")?.getAttribute("data-lit") === "true");
      const callsAfterFirst = scrollSpy.mock.calls.length;
      expect(callsAfterFirst).toBeGreaterThan(0);

      // Clicking piece #3 header folds it even though URL still has #c4
      await act(async () => {
        (workEls[2].querySelector("button") as HTMLButtonElement).click();
      });
      expect(workEls[2].getAttribute("data-open")).toBe("false");
      expect(host.querySelector("#c4")).toBeNull();

      // Re-jumping to the same #c4 unfolds piece #3 again, scrolls, and re-lights #c4
      await act(async () => {
        openPost(1, 112, 4);
      });
      expect(workEls[2].getAttribute("data-open")).toBe("true");
      expect(host.querySelector("#c4")).not.toBeNull();
      await waitFor(() => host.querySelector("#c4")?.getAttribute("data-lit") === "true");
      expect(scrollSpy.mock.calls.length).toBeGreaterThan(callsAfterFirst);
    } finally {
      scrollSpy.mockRestore();
    }
  });

  it("interleaves pieces of work and consecutive ordinary comments in id order", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    sync.rows.comment = [
      { id: 1, rev: 10, key: "o1", post: 1, parent: null, author: 7, body: "普通评论 1", created_at: 1798005800000 },
      { id: 2, rev: 11, key: "w2", post: 1, parent: null, author: 7, body: "事情 2 说明", created_at: 1798005810000 },
      { id: 3, rev: 12, key: "o3", post: 1, parent: null, author: null, body: "普通评论 3", created_at: 1798005820000 },
      { id: 4, rev: 13, key: "o4", post: 1, parent: null, author: 7, body: "普通评论 4", created_at: 1798005830000 },
      { id: 5, rev: 14, key: "w5", post: 1, parent: null, author: 7, body: "事情 5 说明", created_at: 1798005840000 },
    ];
    sync.rows.work = [
      {
        id: 2,
        rev: 15,
        post: 1,
        title: "事情二",
        owner: 1,
        helpers: [],
        after: [],
        state: "done",
        result: "做完了",
        last: null,
        branch: null,
      },
      {
        id: 5,
        rev: 16,
        post: 1,
        title: "事情五",
        owner: 2,
        helpers: [],
        after: [],
        state: "doing",
        result: null,
        last: null,
        branch: null,
      },
    ];
    sync.rows.post[0].work = ["done", "doing"];
    sync.rev = 20;
    store.applySync(sync);
    const { connection } = createMockTransport(store);

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });

    // Direct children of article after <header> and before end <Writer>: Tree([#1]), Work(#2), Tree([#3, #4]), Work(#5)
    const articleChildren = [...host.querySelectorAll("[data-post] > article > :not(header):not([data-writer])")];
    expect(articleChildren.map((el) => el.tagName)).toEqual(["UL", "SECTION", "UL", "SECTION"]);
    expect([...articleChildren[0].querySelectorAll(":scope > li > article")].map((el) => el.id)).toEqual(["c1"]);
    expect(articleChildren[1].getAttribute("data-open")).toBe("false");
    expect([...articleChildren[2].querySelectorAll(":scope > li > article")].map((el) => el.id)).toEqual(["c3", "c4"]);
    // Piece #5 is the only not-done piece -> opens automatically
    expect(articleChildren[3].getAttribute("data-open")).toBe("true");
    expect(articleChildren[3].querySelector("#c5")).not.toBeNull();
  });

  it("hides PostHead title while the body begins with it (including … truncation) and shows it once renamed", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    const longBody = "在外面常要看两台电脑的项目进展，希望微信能直接收到并且按编号回复，不用回到电脑前操作。".repeat(4);
    sync.rows.post[1] = {
      ...sync.rows.post[1],
      title: `${longBody.slice(0, 120)}…`,
      body: longBody,
    };
    store.applySync(sync);
    const { connection } = createMockTransport(store);

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={109} commentId={null} />
        </RuntimeProvider>,
      );
    });
    expect(host.querySelector("[data-post] h1")).toBeNull();
    expect(host.querySelector("[data-prose]")?.textContent).toContain(longBody.slice(0, 40));

    // Once the moderator sets a separate title, <h1> renders
    const post109 = store.getPost(2)!;
    await act(async () => {
      store.applySync({
        db: "fixture",
        rev: 99,
        reset: false,
        post: 2,
        rows: {
          project: [],
          member: [],
          post: [{ ...post109, rev: 99, title: "修复搜索跳转偏差" }],
          comment: [],
          work: [],
          session: [],
          question: [],
        },
      });
    });
    expect(host.querySelector("[data-post] h1")?.textContent).toBe("修复搜索跳转偏差");
  });

  it("keeps newly split pieces folded when the post was opened before splitting", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    sync.rows.post[0] = { ...sync.rows.post[0], work: [] };
    sync.rows.comment = [];
    sync.rows.work = [];
    store.applySync(sync);
    const { connection } = createMockTransport(store);

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });
    expect(host.querySelectorAll("section.work").length).toBe(0);

    // Moderator splits out the first piece while the post is already open: must stay folded (not auto-open)
    const post1 = store.getPost(1)!;
    await act(async () => {
      store.applySync({
        db: "fixture",
        rev: 60,
        reset: false,
        post: 1,
        rows: {
          project: [],
          member: [],
          post: [{ ...post1, rev: 60, work: ["doing"] }],
          comment: [
            {
              id: 21,
              rev: 60,
              key: "split-1",
              post: 1,
              parent: null,
              author: 7,
              body: "@kai 先做后台",
              created_at: 1798014000000,
            },
          ],
          work: [
            {
              id: 21,
              rev: 60,
              post: 1,
              title: "后台部分",
              owner: 1,
              helpers: [],
              after: [],
              state: "doing",
              result: null,
              last: null,
              branch: null,
            },
          ],
          session: [],
          question: [],
        },
      });
    });
    const works = [...host.querySelectorAll("section.work")];
    expect(works.length).toBe(1);
    expect(works[0].getAttribute("data-open")).toBe("false");
    expect(host.querySelector("#c21")).toBeNull();
  });

  it("shows halted session status in the sidebar people list", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    sync.rows.session[0] = { ...sync.rows.session[0], state: "halted" };
    store.applySync(sync);
    const { connection } = createMockTransport(store);

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });
    expect(host.querySelector("aside")?.textContent).toContain(getText().post.halted);
  });

  it("keeps folded pieces out of the open set in a 600-comment 6-piece post and unfolds on jump", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    const comments: Comment[] = [];
    const works: Work[] = [];
    let id = 1;
    // 6 pieces × 100 comments each = 600 comments; piece 1 is the ONLY not-done piece (so only piece 1 opens!)
    for (let w = 0; w < 6; w++) {
      const rootId = id++;
      comments.push({
        id: rootId,
        rev: 100 + rootId,
        key: `w600-${rootId}`,
        post: 1,
        parent: null,
        author: 7,
        body: `第 ${w + 1} 件事说明`,
        created_at: 1798000000000 + rootId * 1000,
      });
      works.push({
        id: rootId,
        rev: 200 + w,
        post: 1,
        title: `事情 ${w + 1}`,
        owner: 1 + (w % 4),
        helpers: [],
        after: [],
        state: w === 0 ? "doing" : "done",
        result: w === 0 ? null : `完成 ${w + 1}`,
        last: null,
        branch: null,
      });
      let parent = rootId;
      for (let k = 1; k < 100; k++) {
        const cid = id++;
        comments.push({
          id: cid,
          rev: 100 + cid,
          key: `w600-${cid}`,
          post: 1,
          parent,
          author: k % 2 === 0 ? 4 : 5,
          body: `事情 ${w + 1} 评论 ${k}`,
          created_at: 1798000000000 + cid * 1000,
        });
        // Build shallow chains of depth 5 under rootId so folding is realistic
        parent = k % 5 === 0 ? rootId : cid;
      }
    }
    sync.rows.comment = comments;
    sync.rows.work = works;
    sync.rows.post[0].work = works.map((w) => w.state);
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

    // Only piece 1 (#1..#100) is open even though folded pieces hold #101..#600!
    // Piece 1 gets its full 80-comment open budget (not starved by folded pieces #101..#600).
    const rendered = host.querySelectorAll("article[id^='c']").length;
    expect(rendered).toBeGreaterThanOrEqual(80);
    expect(rendered).toBeLessThanOrEqual(100);
    expect(host.querySelector("#c100")).not.toBeNull();
    expect(host.querySelector("#c550")).toBeNull();

    // Jumping to #c550 (inside folded piece 6, root #501) opens piece 6 and mounts #c550
    await act(async () => {
      openPost(1, 112, 550);
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={550} />
        </RuntimeProvider>,
      );
    });
    await waitFor(() => host.querySelector("#c550") !== null);
    expect(host.querySelector("#c501")).not.toBeNull();
  });

  it("folds a 600-comment single-tree post initially and unfolds ancestor chain when jumping to an old #c<id>", async () => {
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
    sync.rows.work = [];
    sync.rows.post[0].work = [];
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

    await act(async () => {
      openPost(1, 112, 5);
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
      _resetRouteForTests({ page: "post", project: 1, postN: 112, comment: 9 });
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
    sync.rows.work = [];
    sync.rows.post[0].work = [];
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

    expect(host.querySelector("#c601")).not.toBeNull();
    expect(host.querySelector("#c1")).not.toBeNull();
    expect(host.querySelector("#c10")).not.toBeNull();
    expect(host.querySelector("#c522")).not.toBeNull();
    expect(host.querySelector("#c14")).toBeNull();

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
