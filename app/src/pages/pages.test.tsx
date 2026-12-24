// @vitest-environment happy-dom
import type { Comment, Found, Post as PostRow, Request as CoreRequest, Sync, Work } from "@quattro/contract";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import postFixture from "../../../contract/fixtures/post.json";
import { App } from "../App.tsx";
import { Connection } from "../connection.ts";
import { clearDraft, postDraftKey, replyDraftKey, startDraftKey } from "../drafts.ts";
import { bossFace, getText, openMembers, openPost, RuntimeProvider, Store } from "../hooks.tsx";
import { _resetRouteForTests } from "../route.ts";
import { Composer } from "./Composer.tsx";
import { retryWhy, stoppedWhy } from "./format.ts";
import { _resetHomeSearchForTests, Home } from "./Home.tsx";
import { Post } from "./Post.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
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
function createMockTransport(
  store: Store,
  opts: { refuseFirst?: boolean; refuseMoveMessage?: string; refuseRemoveConflict?: string } = {},
) {
  let rev = 1000;
  let nextPostId = 50;
  let nextPostN = 200;
  let nextCommentId = 50;
  let refusedOnce = false;
  const sent: CoreRequest[] = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const parsed = new URL(urlStr, "http://127.0.0.1:47700");

    if (parsed.pathname === "/find") {
      const project = Number(parsed.searchParams.get("project"));
      const q = (parsed.searchParams.get("q") ?? "").trim().toLowerCase();
      const section = (parsed.searchParams.get("section") ?? "").trim() || null;
      const hits: Found[] = [];
      const matchingPosts = new Set<number>();
      for (const p of store.post.values()) {
        if (p.project !== project) continue;
        if (section && p.section !== section) continue;
        matchingPosts.add(p.id);
        if (
          p.title.toLowerCase().includes(q) ||
          p.body.toLowerCase().includes(q) ||
          (p.result && p.result.toLowerCase().includes(q)) ||
          q === `#${p.n}`
        ) {
          hits.push({ post: p.id, comment: null, by: null, text: p.result ?? p.body.split("\n")[0] });
        }
      }
      for (const c of store.comment.values()) {
        if (matchingPosts.has(c.post) && c.body.toLowerCase().includes(q)) {
          hits.push({ post: c.post, comment: c.id, by: "gem", text: c.body.split("\n")[0] });
        }
      }
      const near = hits.length === 0 && q === "微信 字数";
      if (near) hits.push({ post: 7, comment: null, by: null, text: "微信一条消息最长能发多少字？" });
      return new Response(JSON.stringify({ hits: hits.slice(0, 50), more: hits.length > 50, near }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (parsed.pathname === "/file") {
      const name = parsed.searchParams.get("name") ?? "file.txt";
      return new Response(JSON.stringify({ id: 99, name, size: 12 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    const req = JSON.parse(String(init?.body ?? "{}")) as CoreRequest;
    sent.push(req);
    if (opts.refuseFirst && !refusedOnce && req.do !== "seen") {
      refusedOnce = true;
      return new Response(JSON.stringify({ code: "invalid", message: "bad input" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    rev += 1;
    const now = Date.now();
    if (req.do === "move") {
      if (opts.refuseMoveMessage && req.path === "/taken") {
        return new Response(JSON.stringify({ code: "conflict", message: opts.refuseMoveMessage }), {
          status: 409,
          headers: { "content-type": "application/json" },
        });
      }
      const project = store.getProject(req.project);
      if (!project) {
        return new Response(JSON.stringify({ code: "not_found", message: "project not found" }), { status: 404 });
      }
      const name = req.path.split(/[\\/]/).filter(Boolean).at(-1) ?? req.path;
      const resumedPosts = [...store.post.values()]
        .filter((p) => p.project === req.project && p.state === "halted")
        .map((p) => ({ ...p, rev, state: "doing" as const, error: null }));
      store.applySync({
        db: "fixture",
        rev,
        reset: false,
        post: null,
        rows: {
          project: [{ ...project, rev, path: req.path, name, missing: false }],
          member: [],
          post: resumedPosts,
          comment: [],
          work: [],
          question: [],
          session: [],
        },
      });
      return new Response(JSON.stringify({ rev, id: req.project }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (req.do === "remove") {
      const project = store.getProject(req.project);
      if (!project) {
        return new Response(JSON.stringify({ code: "not_found", message: "project not found" }), { status: 404 });
      }
      if (!req.stop) {
        if (opts.refuseRemoveConflict) {
          return new Response(JSON.stringify({ code: "conflict", message: opts.refuseRemoveConflict }), {
            status: 409,
            headers: { "content-type": "application/json" },
          });
        }
        const working = store.getWorkingPosts(req.project);
        if (working.size > 0) {
          return new Response(
            JSON.stringify({ code: "conflict", message: `${working.size} members working or queued` }),
            {
              status: 409,
              headers: { "content-type": "application/json" },
            },
          );
        }
      }
      const remainingProjects = [...store.project.values()].filter((p) => p.id !== req.project);
      const remainingMembers = [...store.member.values()].filter((m) => m.project !== req.project);
      const remainingPosts = [...store.post.values()].filter((p) => p.project !== req.project);
      const remainingPostIds = new Set(remainingPosts.map((p) => p.id));
      store.applySync({
        db: `fixture-rm-${rev}`,
        rev,
        reset: true,
        post: null,
        rows: {
          project: remainingProjects,
          member: remainingMembers,
          post: remainingPosts,
          comment: [...store.comment.values()].filter((c) => remainingPostIds.has(c.post)),
          work: [...store.work.values()].filter((w) => remainingPostIds.has(w.post)),
          question: [...store.question.values()].filter((q) => remainingPostIds.has(q.post)),
          session: [...store.session.values()].filter((s) => remainingPostIds.has(s.post)),
        },
      });
      return new Response(JSON.stringify({ rev, id: req.project }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (req.do === "post") {
      const id = nextPostId++;
      const n = nextPostN++;
      const originComment = req.origin?.comment != null ? store.getComment(req.origin.comment) : undefined;
      const body = req.body.trim() || originComment?.body || "新帖";
      const post: PostRow = {
        id,
        rev,
        key: req.key,
        project: req.project,
        n,
        title: body.split("\n")[0],
        section: "Question",
        body,
        author: null,
        moderator: 13,
        origin: req.origin ?? null,
        joined: null,
        newer: null,
        state: req.origin ? "doing" : "done",
        result: req.origin ? null : "假后台已经回答",
        todo: null,
        last: req.origin ? null : { by: 13, text: "假后台已经回答" },
        news: false,
        fresh: 0,
        seen_at: now,
        retry_at: null,
        waits_for: null,
        working: [],
        working_on: {},
        work: [],
        error: null,
        created_at: now,
        active_at: now,
        done_at: req.origin ? null : now,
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
      const post = store.getPost(req.post);
      store.applySync({
        db: "fixture",
        rev,
        reset: false,
        post: req.post,
        rows: {
          project: [],
          member: [],
          post: post ? [{ ...post, rev, state: "doing", error: null, retry_at: null, todo: null }] : [],
          comment: [comment],
          work: [],
          question: [],
          session: [],
        },
      });
      return new Response(JSON.stringify({ rev, id }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (req.do === "answer") {
      const q = store.getQuestion(req.question);
      if (!q || q.state !== "open") {
        return new Response(JSON.stringify({ code: "conflict", message: "closed" }), { status: 409 });
      }
      const id = nextCommentId++;
      const body = req.body?.trim() || (req.option !== null ? (q.options[req.option] ?? "") : "");
      const comment: Comment = {
        id,
        rev,
        key: req.key,
        post: q.post,
        parent: q.id,
        author: null,
        body,
        created_at: now,
      };
      const updatedQ = { ...q, rev, state: "answered" as const, picked: req.option, answer: id };
      const updatedWork = q.work !== null ? store.getWork(q.work) : undefined;
      const post = store.getPost(q.post);
      store.applySync({
        db: "fixture",
        rev,
        reset: false,
        post: q.post,
        rows: {
          project: [],
          member: [],
          post: post ? [{ ...post, rev, state: "doing" }] : [],
          comment: [comment],
          work: updatedWork ? [{ ...updatedWork, rev, state: "doing" }] : [],
          question: [updatedQ],
          session: [],
        },
      });
      return new Response(JSON.stringify({ rev, id }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (req.do === "ticked") {
      const post = store.getPost(req.post);
      if (!post) {
        return new Response(JSON.stringify({ code: "not_found", message: "post not found" }), { status: 404 });
      }
      store.applySync({
        db: "fixture",
        rev,
        reset: false,
        post: req.post,
        rows: {
          project: [],
          member: [],
          post: [{ ...post, rev, todo: null }],
          comment: [],
          work: [],
          question: [],
          session: [],
        },
      });
      return new Response(JSON.stringify({ rev, id: req.post }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (req.do === "stop") {
      const post = store.getPost(req.post);
      if (post) {
        if (req.work !== null) {
          const w = store.getWork(req.work);
          const haltedSessions = [...store.session.values()]
            .filter((s) => s.post === req.post && s.work === req.work)
            .map((s) => ({ ...s, rev, state: "halted" as const, work: null }));
          const stoppedMembers = new Set(haltedSessions.map((s) => s.member));
          const remainingWorking = post.working.filter((m) => !stoppedMembers.has(m));
          store.applySync({
            db: "fixture",
            rev,
            reset: false,
            post: req.post,
            rows: {
              project: [],
              member: [],
              post: [{ ...post, rev, working: remainingWorking }],
              comment: [],
              work: w ? [{ ...w, rev, stopped: true }] : [],
              question: [],
              session: haltedSessions,
            },
          });
        } else {
          store.applySync({
            db: "fixture",
            rev,
            reset: false,
            post: req.post,
            rows: {
              project: [],
              member: [],
              post: [{ ...post, rev, state: "halted", working: [] }],
              comment: [],
              work: [],
              question: [],
              session: [],
            },
          });
        }
      }
      return new Response(JSON.stringify({ rev, id: req.post }), { status: 200 });
    }
    if (req.do === "resume") {
      const post = store.getPost(req.post);
      if (post) {
        if (req.work !== null) {
          const w = store.getWork(req.work);
          const resumedSessions = [...store.session.values()]
            .filter((s) => s.post === req.post && s.state === "halted")
            .map((s) => ({ ...s, rev, state: "working" as const, work: req.work }));
          const working = [...new Set([...post.working, ...resumedSessions.map((s) => s.member)])];
          store.applySync({
            db: "fixture",
            rev,
            reset: false,
            post: req.post,
            rows: {
              project: [],
              member: [],
              post: [{ ...post, rev, working }],
              comment: [],
              work: w ? [{ ...w, rev, stopped: false }] : [],
              question: [],
              session: resumedSessions,
            },
          });
        } else {
          const resumedWorks = [...store.work.values()]
            .filter((w) => w.post === req.post && w.stopped)
            .map((w) => ({ ...w, rev, stopped: false }));
          store.applySync({
            db: "fixture",
            rev,
            reset: false,
            post: req.post,
            rows: {
              project: [],
              member: [],
              post: [{ ...post, rev, state: "doing", error: null, retry_at: null }],
              comment: [],
              work: resumedWorks,
              question: [],
              session: [],
            },
          });
        }
      }
      return new Response(JSON.stringify({ rev, id: req.post }), { status: 200 });
    }
    if (req.do === "join") {
      const post = store.getPost(req.post);
      if (post) {
        store.applySync({
          db: "fixture",
          rev,
          reset: false,
          post: req.post,
          rows: {
            project: [],
            member: [],
            post: [{ ...post, rev, state: "done", joined: req.into, working: [] }],
            comment: [],
            work: [],
            question: [],
            session: [],
          },
        });
      }
      return new Response(JSON.stringify({ rev, id: req.post }), { status: 200 });
    }
    if (req.do === "seen") {
      const post = store.getPost(req.post);
      if (post) {
        store.applySync({
          db: "fixture",
          rev,
          reset: false,
          post: req.post,
          rows: {
            project: [],
            member: [],
            post: [{ ...post, rev, news: false, fresh: 0, seen_at: now }],
            comment: [],
            work: [],
            question: [],
            session: [],
          },
        });
      }
      return new Response(JSON.stringify({ rev, id: req.post }), { status: 200 });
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

describe("Home and Post pages (Step 3)", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    localStorage.clear();
    _resetHomeSearchForTests();
    _resetRouteForTests({ page: "home", project: 1 });
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it.each([
    ["MacIntel", true],
    ["Win32", false],
  ] as const)(
    "closes the reply on Escape on %s and consumes the Mac fullscreen shortcut",
    async (platform, consumesEscape) => {
      const os = vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
      vi.stubGlobal("__TAURI_INTERNALS__", {});
      try {
        const close = vi.fn();
        await act(async () => {
          root.render(
            <Composer
              kind="reply"
              draftKey={null}
              placeholder="Reply"
              sendLabel="Send"
              onSubmit={async () => {}}
              onEscape={close}
              t={getText()}
            />,
          );
        });
        const key = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
        host.querySelector("textarea")!.dispatchEvent(key);
        expect(close).toHaveBeenCalledOnce();
        expect(key.defaultPrevented).toBe(consumesEscape);
      } finally {
        os.mockRestore();
        vi.unstubAllGlobals();
      }
    },
  );

  it("renders Home four groups (等你 on top with asking + halted, 进行中, 有新的, 已解决), counts of new comments, beads, halted reason, and search Hits", async () => {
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
        origin: null,
        joined: null,
        newer: null,
        state: "done",
        result: `结论 ${i + 1}`,
        todo: null,
        last: { by: 13, text: `结论 ${i + 1}` },
        news: false,
        fresh: 0,
        seen_at: 1798010400000,
        retry_at: null,
        waits_for: null,
        working: [],
        working_on: {},
        work: [],
        error: null,
        created_at: 1797900000000 - i * 60000,
        active_at: 1797900000000 - i * 60000,
        done_at: 1797900000000 - i * 60000,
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

    const groups = [...host.querySelectorAll("[data-home] > section")];
    expect(groups.map((g) => g.getAttribute("data-tone"))).toEqual(["asking", "doing", "news", "done"]);

    const askingGroup = groups[0];
    const doingGroup = groups[1];
    const newsGroup = groups[2];
    const doneGroup = groups[3];
    // Fixture: #112 (asking), #109 (asking), #104 (halted) -> 3 in 等你; #111, #108, #106, #113 -> 4 in 进行中;
    // #110 (solved, news) -> 有新的; 11 in 已解决 (10 shown)
    expect(askingGroup.querySelectorAll("button.post-row").length).toBe(3);
    expect(doingGroup.querySelectorAll("button.post-row").length).toBe(4);
    expect(doneGroup.querySelectorAll("button.post-row").length).toBe(10);

    // Asking post #112 has #number, ask light, news mark, and 5 beads (done, done, asking, doing, waiting)
    const askingRows = [...askingGroup.querySelectorAll("button.post-row")];
    const row112 = askingRows.find((el) => el.textContent?.includes("微信也能看到远程电脑"))!;
    expect(row112.querySelector(".post-n")?.textContent).toBe("#112");
    expect(row112.getAttribute("data-news")).toBe("true");
    expect(row112.querySelector(".post-title small")?.textContent).toBe(getText().home.fresh(5));
    expect(row112.querySelector('[role="img"]')?.getAttribute("data-light")).toBe("ask");
    expect([...row112.querySelectorAll(".beads i")].map((el) => el.getAttribute("data-stage"))).toEqual([
      "done",
      "done",
      "asking",
      "doing",
      "waiting",
    ]);

    // Halted post #104 shows why
    const row104 = askingRows.find((el) => el.textContent?.includes("安装包再小一些"))!;
    expect(row104.textContent).toContain(getText().stop.quota);

    // Unsplit done post #110 has news=true and 0 beads; #98 has 4 done beads
    const doneRows = [...doneGroup.querySelectorAll("button.post-row")];
    const newsRows = [...newsGroup.querySelectorAll("button.post-row")];
    const row110 = newsRows[0];
    expect(newsRows.map((el) => el.querySelector("b")?.textContent)).toEqual(["微信一条消息最长能发多少字？"]);
    expect(row110.querySelector(".post-title small"), "solved without a new comment: no 0").toBeNull();
    const row98 = doneRows.find((el) => el.textContent?.includes("提交号和分支名可以直接打开 GitHub"))!;
    expect(row110.getAttribute("data-news")).toBe("true");
    expect(row110.querySelector(".beads")).toBeNull();
    expect([...row98.querySelectorAll(".beads i")].map((el) => el.getAttribute("data-stage"))).toEqual([
      "done",
      "done",
      "done",
      "done",
    ]);

    // Search replaces the lists with Hit rows while query has words, and restores on clear
    const searchInput = host.querySelector("input.search") as HTMLInputElement;
    expect(searchInput).not.toBeNull();
    await act(async () => {
      setInputValue(searchInput, "微信");
    });
    await waitFor(() => host.querySelectorAll("button.hit").length > 0);
    expect(host.querySelectorAll("[data-home] > section").length).toBe(0);
    expect(host.querySelector("button.hit")?.textContent).toContain("微信");
    // search hits show post state alongside time
    const hitStates = [...host.querySelectorAll("button.hit .hit-meta small")].map((e) => e.textContent);
    expect(hitStates).toContain(getText().post.state.asking);
    expect(hitStates).toContain(getText().post.state.done);
    expect(host.querySelector("[data-home] > p.notice")).toBeNull();
    // a comment says whose words it shows
    expect([...host.querySelectorAll("button.hit em")].map((e) => e.textContent)).toContain("gem");

    await act(async () => {
      setInputValue(searchInput, "");
    });
    expect(host.querySelectorAll("[data-home] > section").length).toBe(4);

    // Section filter narrows both the home lists and search results, and is remembered per project
    const sectionSelect = host.querySelector("header select.select") as HTMLSelectElement;
    expect(sectionSelect).not.toBeNull();
    await act(async () => {
      sectionSelect.value = "Question";
      sectionSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const questionRows = [...host.querySelectorAll("button.post-row")];
    expect(questionRows.length).toBeGreaterThan(0);
    expect(questionRows.every((el) => el.textContent?.includes(getText().sectionName("Question")))).toBe(true);

    // Search while filtered by section only returns hits in that section
    await act(async () => {
      setInputValue(searchInput, "微信");
    });
    await waitFor(() => host.querySelectorAll("button.hit").length > 0);
    const filteredHits = [...host.querySelectorAll("button.hit")];
    expect(filteredHits.every((el) => el.textContent?.includes("#110"))).toBe(true);

    // Clear section filter back to all sections before verifying query persistence
    await act(async () => {
      sectionSelect.value = "";
      sectionSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await waitFor(() => host.querySelectorAll("button.hit").length > filteredHits.length);

    // Search query is remembered per project when leaving Home and coming back
    await act(async () => {
      setInputValue(searchInput, "微信");
    });
    await waitFor(() => host.querySelectorAll("button.hit").length > 0);
    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });
    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Home projectId={1} />
        </RuntimeProvider>,
      );
    });
    expect((host.querySelector("input.search") as HTMLInputElement).value).toBe("微信");
    await waitFor(() => host.querySelectorAll("button.hit").length > 0);
  });

  it("says so above posts that are only like the search, and above nothing else", async () => {
    const store = new Store();
    store.applySync(structuredClone(postFixture) as Sync);
    const { connection } = createMockTransport(store);
    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Home projectId={1} />
        </RuntimeProvider>,
      );
    });
    const searchInput = host.querySelector("input.search") as HTMLInputElement;
    const search = (words: string) => act(async () => setInputValue(searchInput, words));
    const note = () => host.querySelector("[data-home] > p.notice")?.textContent;

    await search("微信 字数");
    await waitFor(() => host.querySelectorAll("button.hit").length === 1);
    expect(note()).toBe(getText().home.searchNear);
    await search("微信");
    await waitFor(() => host.querySelectorAll("button.hit").length > 1);
    expect(note()).toBeUndefined();
    await search("nowhere at all");
    await waitFor(() => host.textContent!.includes(getText().home.noHits));
    expect(note()).toBeUndefined();
  });

  it("says which post was joined into which, and opens the one that goes on", async () => {
    const store = new Store();
    const base = structuredClone(postFixture) as Sync;
    const from = base.rows.post.find((p) => p.n === 98)!;
    const into = base.rows.post.find((p) => p.n === 109)!;
    Object.assign(from, { state: "done", result: null, joined: into.id, news: false, fresh: 1 });
    into.last = { by: null, text: "#98" };
    // A number alone that is not of a post joined into this one stays as it was written.
    const other = base.rows.post.find((p) => p.n === 112)!;
    other.last = { by: null, text: "#98" };
    store.applySync(base);
    const { connection, sent } = createMockTransport(store);
    _resetRouteForTests({ page: "home", project: 1 });
    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Home projectId={1} />
        </RuntimeProvider>,
      );
    });
    const row = (key: string) => host.querySelector(`[data-id="${key}"]`) as HTMLButtonElement;
    const line = (key: string) => row(key).querySelector(".post-line")?.textContent;
    const t = getText();
    expect(line(from.key)).toBe(`${t.post.joinedWhy} #109 ${into.title}`);
    expect(line(into.key)).toBe(t.post.joinedHere(98, from.title));
    expect(line(other.key)).toBe(`${t.boss}#98`);

    await act(async () => row(from.key).click());
    expect(window.location.pathname).toBe("/1/109");
    await waitFor(() => sent.some((r) => r.do === "seen" && r.post === from.id));
  });

  it("says beside a result which later post changed it", async () => {
    const store = new Store();
    const base = structuredClone(postFixture) as Sync;
    const old = base.rows.post.find((p) => p.n === 98)!;
    const later = base.rows.post.find((p) => p.n === 109)!;
    Object.assign(old, { state: "done", result: "By hand", newer: later.id, news: false, fresh: 1 });
    store.applySync(base);
    const { connection } = createMockTransport(store);
    _resetRouteForTests({ page: "home", project: 1 });
    const show = (page: React.ReactNode) =>
      act(async () => {
        root.render(
          <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>{page}</RuntimeProvider>,
        );
      });
    const t = getText();
    await show(<Home projectId={1} />);
    expect(host.querySelector(`[data-id="${old.key}"] .post-line`)?.textContent).toContain(
      `${t.post.newer(109)} · By hand`,
    );
    await show(<Post projectId={1} postN={98} commentId={null} />);
    const link = host.querySelector("[data-result] + .post-link") as HTMLButtonElement;
    expect(link.textContent).toContain(`${t.post.newerWhy}#109${later.title}`);
    await act(async () => link.click());
    expect(window.location.pathname).toBe("/1/109");
  });

  it("shows a 'first 50 only' note when search matches more than 50 hits", async () => {
    const store = new Store();
    const base = structuredClone(postFixture) as Sync;
    const sample = base.rows.post.find((p) => p.state === "done")!;
    for (let i = 0; i < 55; i++) {
      base.rows.post.push({
        ...sample,
        id: 500 + i,
        key: `many-search-${i}`,
        n: 200 + i,
        title: `批量旧帖 ${i}`,
        result: "批量命中结果",
        active_at: sample.active_at - (i + 1) * 1000,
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

    const searchInput = host.querySelector("input.search") as HTMLInputElement;
    await act(async () => {
      setInputValue(searchInput, "批量旧帖");
    });
    await waitFor(() => host.querySelectorAll("button.hit").length === 50);
    expect(host.querySelector("[data-home] > p.notice")?.textContent).toBe(getText().home.searchMore);
  });

  it("keeps working posts in 进行中 with unread counts and groups only unseen solved posts in 有新的", async () => {
    const store = new Store();
    store.applySync(structuredClone(postFixture) as Sync);
    const { connection } = createMockTransport(store);
    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Home projectId={1} />
        </RuntimeProvider>,
      );
    });
    const groupOf = (n: number) => {
      const { key } = store.getPostByNumber(1, n)!;
      const rows = host.querySelectorAll(`[data-id="${key}"]`);
      expect(rows.length).toBe(1);
      return rows[0].closest("section")!.getAttribute("data-tone");
    };
    const set = (n: number, change: Partial<PostRow>) =>
      act(async () => {
        const post = { ...store.getPostByNumber(1, n)!, ...change };
        const none = { project: [], member: [], comment: [], work: [], question: [], session: [] };
        store.applySync({ db: "fixture", rev: 2000, reset: false, post: null, rows: { ...none, post: [post] } });
      });

    // #111 at work, #98 solved, #109 waits for the boss
    for (const n of [111, 98, 109]) await set(n, { fresh: 2 });
    expect([111, 98, 109].map(groupOf)).toEqual(["doing", "news", "asking"]);
    const activeRow = host.querySelector(`[data-id="${store.getPostByNumber(1, 111)!.key}"]`)!;
    expect(activeRow.getAttribute("data-news")).toBe("false");
    expect(activeRow.querySelector(".post-title small")?.textContent).toBe(getText().home.fresh(2));
    expect(activeRow.querySelector(".post-line")?.textContent).toBe(
      getText().home.activity([
        { name: "mira", title: "聊天表格" },
        { name: "iris", title: "知识文档表格" },
      ]),
    );
    expect(store.getHomeGroups(1).news.map((id) => store.getPost(id)!.n)).toEqual([110, 98]);
    expect(host.querySelectorAll(".post-title small").length).toBe(4);
    for (const n of [111, 98, 110]) await act(async () => connection.seen(store.getPostByNumber(1, n)!.id));
    expect([111, 98, 110].map(groupOf)).toEqual(["doing", "done", "done"]);
    expect(host.querySelector('section[data-tone="news"]')).toBeNull();
  });

  it("lists the newest 5 of many unread results, and the rest on demand", async () => {
    const store = new Store();
    const base = structuredClone(postFixture) as Sync;
    const sample = base.rows.post.find((p) => p.n === 110)!;
    for (let i = 1; i <= 26; i++) {
      const at = sample.active_at - i * 1000;
      base.rows.post.push({ ...sample, id: 500 + i, key: `unread-${i}`, n: 200 + i, active_at: at });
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
    const news = host.querySelector('section[data-tone="news"]')!;
    const numbers = () => [...news.querySelectorAll(".post-n")].map((el) => el.textContent);
    expect(news.querySelector("h3 small")?.textContent).toBe("27");
    expect(numbers()).toEqual(["#110", "#201", "#202", "#203", "#204"]);
    const more = news.querySelector<HTMLButtonElement>(":scope > button:not(.post-row)")!;
    expect(more.textContent).toBe(getText().home.more(22));
    await act(async () => more.click());
    expect(numbers().length).toBe(27);
    expect(news.querySelector(":scope > button:not(.post-row)")).toBeNull();
  });

  it("says that the boss saw what comes while the post is open, also when it is no news", async () => {
    const store = new Store();
    store.applySync(structuredClone(postFixture) as Sync);
    const { connection, sent } = createMockTransport(store);
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={98} commentId={null} />
        </RuntimeProvider>,
      );
    });
    const seen = () => sent.filter((r) => r.do === "seen").length;
    await waitFor(() => seen() === 1);
    await act(async () => {
      const post = { ...store.getPostByNumber(1, 98)!, fresh: 1, rev: 3000 };
      const none = { project: [], member: [], comment: [], work: [], question: [], session: [] };
      store.applySync({ db: "fixture", rev: 3000, reset: false, post: null, rows: { ...none, post: [post] } });
    });
    await waitFor(() => seen() === 2 && store.getPostByNumber(1, 98)!.fresh === 0);
  });

  it("keeps text and attachments next to the writer when split or question answer is refused, and shows option error beside the question", async () => {
    const store = new Store();
    store.applySync(structuredClone(postFixture) as Sync);
    const { connection } = createMockTransport(store, { refuseFirst: true });
    clearDraft(replyDraftKey(1, 6));

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });

    const t = getText();
    // 1. Refused option pick on Question #6 shows error right inside #c6, NOT in PostHead
    const askOpt0 = host.querySelector("#c6 .ask .options > button") as HTMLButtonElement;
    await act(async () => {
      askOpt0.click();
    });
    await waitFor(() => host.querySelector('#c6 [role="alert"]') !== null);
    expect(host.querySelector('#c6 [role="alert"]')?.textContent).toBe(t.refusal.invalid);
    expect(host.querySelector('[data-post] > article > header [role="alert"]')).toBeNull();

    // 2. Refused split keeps typed text, uploaded attachment, stays open, shows error beside the split writer, and succeeds on retry
    const store2 = new Store();
    store2.applySync(structuredClone(postFixture) as Sync);
    const { connection: conn2 } = createMockTransport(store2, { refuseFirst: true });
    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store: store2, connection: conn2, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });

    const c8SplitBtn = [...host.querySelectorAll("#c8 header button")].find(
      (b) => b.textContent === t.post.split,
    ) as HTMLButtonElement;
    await act(async () => {
      c8SplitBtn.click();
    });
    const splitLi = host.querySelector("#c8 ~ ul > li:last-child")!;
    const fileInput = splitLi.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["hello"], "note.txt", { type: "text/plain" });
    Object.defineProperty(fileInput, "files", { value: [file], configurable: true });
    await act(async () => {
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await waitFor(
      () => splitLi.textContent?.includes("note.txt") === true && !splitLi.textContent.includes(t.post.uploading),
    );

    const splitTa = splitLi.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      setInputValue(splitTa, "保留这段分帖说明");
    });
    await act(async () => {
      splitTa.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    // First attempt refused -> text, attachment, writer, and local alert all remain
    await waitFor(() => splitLi.querySelector('[role="alert"]') !== null);
    expect(splitLi.querySelector('[role="alert"]')?.textContent).toBe(t.refusal.invalid);
    expect(splitTa.value).toBe("保留这段分帖说明");
    expect(splitLi.textContent).toContain("note.txt");

    // Second attempt succeeds -> closes writer and appends the new split PostLink under #c8
    await act(async () => {
      splitTa.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await waitFor(() => store2.getSplitsFromComment(8).length === 1);
    expect(host.querySelector('#c8 ~ ul [data-writer="reply"]')).toBeNull();
    const splitPost = store2.getPost(store2.getSplitsFromComment(8)[0])!;
    expect(splitPost.body).toContain("保留这段分帖说明");
    expect(splitPost.body).toContain("[note.txt](quattro:file/99)");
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
      setInputValue(ta, "新版帖子测试问题");
    });

    await act(async () => {
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true }));
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    });
    expect(sent.length).toBe(0);

    await act(async () => {
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const t = getText();
    await waitFor(() => store.getPendingPosts(1).some((p) => p.error !== null));
    const failedRow = host.querySelector('section[data-tone="doing"] button.post-row') as HTMLButtonElement;
    expect(failedRow.textContent).toContain(t.post.retry);

    await act(async () => {
      failedRow.click();
    });
    await waitFor(() => store.getProjectPostIds(1).done.some((id) => store.getPost(id)?.body === "新版帖子测试问题"));
    expect(sent.length).toBe(2);
    expect(sent[0].key).toBe(sent[1].key);
  });

  it("renders Post #112 open asking & boss pieces, fresh marks, Ask one-click answer, split off (empty), and PostLinks", async () => {
    const store = new Store();
    store.applySync(structuredClone(postFixture) as Sync);
    const { connection, sent } = createMockTransport(store);
    clearDraft(postDraftKey(1));
    clearDraft(replyDraftKey(1, 7));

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

    // On Post #112: #3 (asking) and #7 (boss wrote #9) open automatically; #1, #2, #13 are folded
    const workEls = [...host.querySelectorAll("section.work")];
    expect(workEls.length).toBe(5);
    expect(workEls.map((el) => el.getAttribute("data-open"))).toEqual(["false", "false", "true", "true", "false"]);
    expect(workEls.map((el) => el.getAttribute("data-stage"))).toEqual(["done", "done", "asking", "doing", "waiting"]);
    expect(workEls.map((el) => el.querySelector(".work-stage")?.textContent)).toEqual([
      t.work.stage.done,
      t.work.stage.done,
      t.work.stage.asking,
      t.work.stage.doing,
      t.work.stage.waiting,
    ]);
    expect(workEls[2].querySelector(".work-line")).toBeNull();

    // Right sidebar shows which piece each working member is on, alongside their live now line
    const people = [...host.querySelectorAll("aside .person")];
    const personByName = (name: string) => people.find((el) => el.querySelector("b")?.textContent === name)!;
    expect(personByName("vic").querySelector(".person-work")).toBeNull();
    expect(personByName("stella").querySelector(".person-work")?.textContent).toBe("两台电脑重名怎么办");
    expect(personByName("stella").textContent).toContain("正在改设置里的提示");
    expect(personByName("rex").querySelector(".person-work")?.textContent).toBe("两台电脑重名怎么办");
    expect(personByName("iris").querySelector(".person-work")).toBeNull();

    // Fresh marks (seen_at = 1798010400000): #c5, #c6, #c11, #c12 are fresh; #c3, #c4, #c7..#c10 are not;
    // folded piece #13 has fresh comment #13 -> .work-head[data-fresh="true"]!
    expect(host.querySelector("#c3")?.getAttribute("data-fresh")).toBe("false");
    expect(host.querySelector("#c5")?.getAttribute("data-fresh")).toBe("true");
    expect(host.querySelector("#c6")?.getAttribute("data-fresh")).toBe("true");
    expect(host.querySelector("#c9")?.getAttribute("data-fresh")).toBe("false");
    expect(host.querySelector("#c12")?.getAttribute("data-fresh")).toBe("true");
    expect(workEls[0].querySelector(".work-head")?.getAttribute("data-fresh")).toBe("false");
    expect(workEls[4].querySelector(".work-head")?.getAttribute("data-fresh")).toBe("true");

    // #c5 shows PostLink to #113 split off from it; sidebar Related section also lists #113
    expect(host.querySelector("#c5 .post-link")?.textContent).toContain("#113");
    expect(host.querySelector("aside")?.textContent).toContain("#113");
    expect(host.querySelector("aside")?.textContent).toContain(t.post.related);

    // #c6 has open Ask with 2 options and amber ask light; one click picks option 0 immediately
    expect(host.querySelector("#c6 [role='img']")?.getAttribute("data-light")).toBe("ask");
    const askButtons = [...host.querySelectorAll("#c6 .ask .options > button")];
    expect(askButtons.length).toBe(2);
    expect(askButtons[0].getAttribute("data-best")).toBe("true");
    await act(async () => {
      (askButtons[0] as HTMLButtonElement).click();
    });
    await waitFor(() => store.getQuestion(6)?.state === "answered");
    expect(sent.find((r) => r.do === "answer")).toMatchObject({ do: "answer", question: 6, option: 0, body: null });
    expect(host.querySelector("#c6 [data-picked]")?.textContent).toContain("回复时写编号");
    expect(host.querySelectorAll("#c6 .ask .options > button").length).toBe(0);

    // 「另开一帖」 on #c8 can be sent empty; reader stays on #112 and new PostLink appears below #c8
    const c8SplitBtn = [...host.querySelectorAll("#c8 header button")].find((b) => b.textContent === t.post.split) as
      HTMLButtonElement | undefined;
    expect(c8SplitBtn).not.toBeUndefined();
    await act(async () => {
      c8SplitBtn!.click();
    });
    const splitTa = host.querySelector('#c8 ~ ul [data-writer="reply"] textarea') as HTMLTextAreaElement;
    expect(splitTa).not.toBeNull();
    // Send empty via Enter
    await act(async () => {
      splitTa.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await waitFor(() => store.getSplitsFromComment(8).length === 1);
    expect(host.querySelector("#c8 .post-link")).not.toBeNull();
    expect(host.querySelector("h1")?.textContent).toBe("微信也能看到远程电脑");

    // Reply directly to open piece #7 via its reply Writer (answers comment #7)
    const work7Ta = workEls[3].querySelector('[data-writer="reply"] textarea') as HTMLTextAreaElement;
    await act(async () => {
      setInputValue(work7Ta, "编号规则就按这个定");
    });
    await act(async () => {
      work7Ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await waitFor(() =>
      store.getChildCommentIds(1, 7).some((id) => store.getComment(id)?.body === "编号规则就按这个定"),
    );
  });

  it("stops and resumes a single piece while another keeps running, showing stopped state in both row and opened view", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    // Have two pieces running concurrently: iris (member 3) on piece #3, stella (member 4) on piece #7
    sync.rows.work[2] = { ...sync.rows.work[2], state: "doing", stopped: false };
    sync.rows.question = [];
    sync.rows.session[3] = { ...sync.rows.session[3], state: "working", work: 3 };
    sync.rows.post[0] = { ...sync.rows.post[0], state: "doing", working: [3, 4, 5] };
    store.applySync(sync);
    const { connection, sent } = createMockTransport(store);

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });

    const t = getText();
    const workEls = [...host.querySelectorAll("section.work")];
    // Finished pieces (#1, #2) have no stop/resume button; unfinished pieces (#3, #7, #13) show Stop without hunting
    expect(workEls[0].querySelector(".work-bar > .button")).toBeNull();
    expect(workEls[1].querySelector(".work-bar > .button")).toBeNull();
    expect(workEls[2].querySelector(".work-bar > .button")?.textContent).toBe(t.post.stop);
    expect(workEls[3].querySelector(".work-bar > .button")?.textContent).toBe(t.post.stop);
    expect(workEls[4].querySelector(".work-bar > .button")?.textContent).toBe(t.post.stop);

    // Stop piece #7 (open): sends stop(1, 7), marks piece #7 stopped in row & opened view, while piece #3 keeps running
    await act(async () => {
      (workEls[3].querySelector(".work-bar > .button") as HTMLButtonElement).click();
    });
    await waitFor(() => store.getWork(7)?.stopped === true);
    expect(sent.find((r) => r.do === "stop")).toMatchObject({ do: "stop", post: 1, work: 7 });
    expect(workEls[3].getAttribute("data-stopped")).toBe("true");
    expect(workEls[3].querySelector(".work-stage")?.textContent).toBe(t.work.stopped);
    expect(workEls[3].querySelector(".work-bar > .button")?.textContent).toBe(t.post.resume);
    expect(workEls[3].querySelector('.work-body > [role="status"]')?.textContent).toContain(t.work.stoppedNote);
    expect(workEls[3].querySelector('.work-body > [role="status"] .button')?.textContent).toBe(t.post.resume);

    // Piece #3 is untouched and still running (owner iris still lit "work")
    expect(workEls[2].getAttribute("data-stopped")).toBeNull();
    expect(workEls[2].querySelector(".work-bar > .button")?.textContent).toBe(t.post.stop);
    expect(workEls[2].querySelector('.work-head [role="img"]')?.getAttribute("data-light")).toBe("work");
    expect(store.getPost(1)?.working).toContain(3);

    // Fold piece #7: folded row still clearly shows stopped status and Resume button
    await act(async () => {
      (workEls[3].querySelector(".work-head") as HTMLButtonElement).click();
    });
    expect(workEls[3].getAttribute("data-open")).toBe("false");
    expect(workEls[3].querySelector(".work-stage")?.textContent).toBe(t.work.stopped);
    expect(workEls[3].querySelector(".work-bar > .button")?.textContent).toBe(t.post.resume);

    // Resume piece #7 from the row button: sends resume(1, 7) and restores running state
    await act(async () => {
      (workEls[3].querySelector(".work-bar > .button") as HTMLButtonElement).click();
    });
    await waitFor(() => store.getWork(7)?.stopped === false);
    expect(sent.find((r) => r.do === "resume")).toMatchObject({ do: "resume", post: 1, work: 7 });
    expect(workEls[3].getAttribute("data-stopped")).toBeNull();
    expect(workEls[3].querySelector(".work-bar > .button")?.textContent).toBe(t.post.stop);
  });

  it("shows origin link under post text on #113 and supports Menu stop / resume / join", async () => {
    const store = new Store();
    store.applySync(structuredClone(postFixture) as Sync);
    const { connection, sent } = createMockTransport(store);

    // Open #113 (origin: post 1, comment 5; no unfinished works so join is allowed)
    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={113} commentId={null} />
        </RuntimeProvider>,
      );
    });
    const t = getText();
    expect(host.querySelector("[data-post] > article > header .post-link")?.textContent).toContain("#112");
    expect(host.querySelector("aside")?.textContent).toContain("#112");

    // Open menu -> click Stop
    const menuTrigger = host.querySelector('button[aria-haspopup="menu"]') as HTMLButtonElement;
    expect(menuTrigger).not.toBeNull();
    await act(async () => {
      menuTrigger.click();
    });
    const stopItem = [...host.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === t.post.stop) as
      HTMLButtonElement | undefined;
    expect(stopItem).not.toBeUndefined();
    await act(async () => {
      stopItem!.click();
    });
    await waitFor(() => store.getPost(9)?.state === "halted");
    expect(sent.some((r) => r.do === "stop" && r.post === 9)).toBe(true);

    // Re-open menu -> now shows Resume; click Resume
    await act(async () => {
      menuTrigger.click();
    });
    const resumeItem = [...host.querySelectorAll('[role="menuitem"]')].find(
      (el) => el.textContent === t.post.resume,
    ) as HTMLButtonElement | undefined;
    expect(resumeItem).not.toBeUndefined();
    await act(async () => {
      resumeItem!.click();
    });
    await waitFor(() => store.getPost(9)?.state === "doing");

    // Re-open menu -> click Join (keeps menu open, reveals Search + Hits), pick #112
    await act(async () => {
      menuTrigger.click();
    });
    const joinItem = [...host.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === t.post.join) as
      HTMLButtonElement | undefined;
    expect(joinItem).not.toBeUndefined();
    await act(async () => {
      joinItem!.click();
    });
    const joinSearch = host.querySelector(".menu-panel input.search") as HTMLInputElement;
    expect(joinSearch).not.toBeNull();
    await act(async () => {
      setInputValue(joinSearch, "远程电脑");
    });
    await waitFor(() => host.querySelectorAll(".menu-panel button.hit").length > 0);
    await act(async () => {
      (host.querySelector(".menu-panel button.hit") as HTMLButtonElement).click();
    });
    await waitFor(() => store.getPost(9)?.joined === 1);
    expect(host.querySelectorAll("[data-post] > article > header .post-link").length).toBe(2);
  });

  it("opens a folded piece on `#c<id>` jump, scrolls and lights once, allows folding again, and re-lights on re-jump", async () => {
    const store = new Store();
    store.applySync(structuredClone(postFixture) as Sync);
    const { connection } = createMockTransport(store);
    const scrollSpy = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});

    try {
      // Jump directly to #c1 (folded done piece #1)
      _resetRouteForTests({ page: "post", project: 1, postN: 112, comment: 1 });
      await act(async () => {
        root.render(
          <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
            <Post projectId={1} postN={112} commentId={1} />
          </RuntimeProvider>,
        );
      });

      const workEls = [...host.querySelectorAll("section.work")];
      expect(workEls[0].getAttribute("data-open")).toBe("true");
      expect(host.querySelector("#c1")).not.toBeNull();
      await waitFor(() => host.querySelector("#c1")?.getAttribute("data-lit") === "true");
      const callsAfterFirst = scrollSpy.mock.calls.length;
      expect(callsAfterFirst).toBeGreaterThan(0);

      // Clicking piece #1 header folds it even though URL still has #c1
      await act(async () => {
        (workEls[0].querySelector("button") as HTMLButtonElement).click();
      });
      expect(workEls[0].getAttribute("data-open")).toBe("false");
      expect(host.querySelector("#c1")).toBeNull();

      // Re-jumping to the same #c1 unfolds piece #1 again, scrolls, and re-lights #c1
      await act(async () => {
        openPost(1, 112, 1);
      });
      expect(workEls[0].getAttribute("data-open")).toBe("true");
      expect(host.querySelector("#c1")).not.toBeNull();
      await waitFor(() => host.querySelector("#c1")?.getAttribute("data-lit") === "true");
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
        stopped: false,
        result: "做完了",
        done_at: null,
        dropped: false,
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
        stopped: false,
        result: null,
        done_at: null,
        dropped: false,
        last: null,
        branch: null,
      },
    ];
    sync.rows.question = [];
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

    const articleChildren = [...host.querySelectorAll("[data-post] > article > :not(header, .away, [data-writer])")];
    expect(articleChildren.map((el) => el.tagName)).toEqual(["UL", "SECTION", "UL", "SECTION"]);
    expect([...articleChildren[0].querySelectorAll(":scope > li > article")].map((el) => el.id)).toEqual(["c1"]);
    expect(articleChildren[1].getAttribute("data-open")).toBe("false");
    expect([...articleChildren[2].querySelectorAll(":scope > li > article")].map((el) => el.id)).toEqual(["c3", "c4"]);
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
          question: [],
          session: [],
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
    sync.rows.question = [];
    store.applySync(sync);
    const { connection } = createMockTransport(store);

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });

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
              stopped: false,
              result: null,
              done_at: null,
              dropped: false,
              last: null,
              branch: null,
            },
          ],
          question: [],
          session: [],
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
        stopped: false,
        result: w === 0 ? null : `完成 ${w + 1}`,
        done_at: null,
        dropped: false,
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
        parent = k % 5 === 0 ? rootId : cid;
      }
    }
    sync.rows.comment = comments;
    sync.rows.work = works;
    sync.rows.question = [];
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

    const rendered = host.querySelectorAll("article[id^='c']").length;
    expect(rendered).toBeGreaterThanOrEqual(80);
    expect(rendered).toBeLessThanOrEqual(100);
    expect(host.querySelector("#c100")).not.toBeNull();
    expect(host.querySelector("#c550")).toBeNull();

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
    sync.rows.question = [];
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
    expect(zh.home.asking).toBe("等你");
    expect(zh.post.split).toBe("另开一帖");

    const en = getText("en");
    expect(en.sectionName("Feature")).toBe("Feature");
    expect(en.home.asking).toBe("Waiting for you");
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

  it("formats retry_at lines for both service outages and used-up quotas, including non-today dates, in zh and en", () => {
    const zh = getText("zh");
    const en = getText("en");
    const now = new Date(2026, 11, 24, 5, 0, 0).getTime();
    const today0512 = new Date(2026, 11, 24, 5, 12, 0).getTime();
    const tomorrow0900 = new Date(2026, 11, 25, 9, 0, 0).getTime();
    const laterDec26 = new Date(2026, 11, 26, 9, 30, 0).getTime();
    const nextYear = new Date(2027, 0, 2, 12, 0, 0).getTime();

    expect(retryWhy("API Error: 503 Service Unavailable", today0512, zh.retry, now)).toEqual({
      line: "连不上服务，05:12 再试",
      quota: false,
    });
    expect(retryWhy("API Error: 503 Service Unavailable", today0512, en.retry, now)).toEqual({
      line: "Cannot reach the service, trying again at 05:12",
      quota: false,
    });

    expect(retryWhy("You've hit your session limit · resets 5:12am", today0512, zh.retry, now)).toEqual({
      line: "额度已用完，05:12 再试",
      quota: true,
    });
    expect(retryWhy("You've hit your session limit · resets 5:12am", today0512, en.retry, now)).toEqual({
      line: "Usage limit reached, trying again at 05:12",
      quota: true,
    });

    expect(retryWhy("Your quota will reset after 28h.", tomorrow0900, zh.retry, now).line).toBe(
      "额度已用完，明天 09:00 再试",
    );
    expect(retryWhy("Your quota will reset after 28h.", tomorrow0900, en.retry, now).line).toBe(
      "Usage limit reached, trying again tomorrow at 09:00",
    );

    expect(retryWhy("usageLimitExceeded", laterDec26, zh.retry, now).line).toBe("额度已用完，12月26日 09:30 再试");
    expect(retryWhy("usageLimitExceeded", laterDec26, en.retry, now).line).toBe(
      "Usage limit reached, trying again on 12/26 at 09:30",
    );

    for (const said of [
      "You've hit your limit",
      "You've reached your Opus limit for this week.",
      "You're out of extra usage",
      "Your workspace is out of credits.",
      "Antigravity: RESOURCE_EXHAUSTED (code 429)",
    ]) {
      expect(retryWhy(said, today0512, zh.retry, now).line).toBe("额度已用完，05:12 再试");
    }
    const busy = "API Error: Server is temporarily limiting requests (not your usage limit)";
    expect(retryWhy(busy, today0512, zh.retry, now).quota).toBe(false);

    expect(retryWhy("rate limit", nextYear, zh.retry, now).line).toBe("额度已用完，2027年1月2日 12:00 再试");
    expect(retryWhy("rate limit", nextYear, en.retry, now).line).toBe(
      "Usage limit reached, trying again on 2027/1/2 at 12:00",
    );
  });

  it("shows calm retry_at lines on Home for outage and quota without buttons, and clears them when running again", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    const now = new Date();
    const todayLater = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 45, 0).getTime();
    const twoDaysLater = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2, 9, 15, 0).getTime();
    const p5 = sync.rows.post.find((p) => p.n === 106)!;
    p5.error = "API Error: 503 Service Unavailable";
    p5.retry_at = todayLater;
    const p4 = sync.rows.post.find((p) => p.n === 108)!;
    p4.error = "You've hit your weekly limit";
    p4.retry_at = twoDaysLater;
    store.applySync(sync);
    const { connection } = createMockTransport(store);

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Home projectId={1} />
        </RuntimeProvider>,
      );
    });

    const t = getText();
    const doingSection = host.querySelector('section[data-tone="doing"]')!;
    const doingRows = [...doingSection.querySelectorAll("button.post-row")];
    const row106 = doingRows.find((el) => el.textContent?.includes("任务完成后，要不要自动清理临时文件"))!;
    const row108 = doingRows.find((el) => el.textContent?.includes("成员开始工作和空闲时，过渡再平滑一些"))!;
    expect(row106).toBeTruthy();
    expect(row108).toBeTruthy();
    const expectedAway = retryWhy(p5.error, todayLater, t.retry).line;
    expect(row106.textContent).toContain(expectedAway);
    expect(row106.textContent).toContain("23:45");
    expect(row106.textContent).not.toContain(t.retry.now);

    const expectedQuota = retryWhy(p4.error, twoDaysLater, t.retry).line;
    expect(row108.textContent).toContain(expectedQuota);
    expect(row108.textContent).toContain("09:15");
    expect(row108.textContent).not.toContain(t.retry.now);

    // When the post runs again (retry_at clears to null), the Home row shows current activity again.
    await act(async () => {
      store.applySync({
        db: "fixture",
        rev: 200,
        reset: false,
        post: null,
        rows: {
          project: [],
          member: [],
          post: [{ ...p5, rev: 200, error: null, retry_at: null }],
          comment: [],
          work: [],
          question: [],
          session: [],
        },
      });
    });

    const updated106 = [...host.querySelectorAll('section[data-tone="doing"] button.post-row')].find((el) =>
      el.textContent?.includes("任务完成后，要不要自动清理临时文件"),
    )!;
    expect(updated106.textContent).not.toContain(expectedAway);
    expect(updated106.textContent).toContain(t.home.activity([]));
  });

  it("shows calm retry_at line with Try now button on Post for outage and quota, and removes it when resumed or running again", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    const now = new Date();
    const todayLater = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 45, 0).getTime();
    const twoDaysLater = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2, 9, 15, 0).getTime();
    const p5 = sync.rows.post.find((p) => p.n === 106)!;
    p5.error = "API Error: 503 Service Unavailable";
    p5.retry_at = todayLater;
    const p4 = sync.rows.post.find((p) => p.n === 108)!;
    p4.error = "You've hit your usage limit";
    p4.retry_at = twoDaysLater;
    store.applySync(sync);
    const { connection, sent } = createMockTransport(store);
    const t = getText();

    // 1. Outage post (#106): calm status above writer, Try now calls resume and clears it.
    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={106} commentId={null} />
        </RuntimeProvider>,
      );
    });

    const status = host.querySelector('[data-post] [role="status"][data-tone="calm"]')!;
    expect(status).not.toBeNull();
    expect(status.textContent).toContain(retryWhy(p5.error, todayLater, t.retry).line);
    expect(host.textContent).not.toContain(t.post.noComments);

    const tryNowBtn = [...status.querySelectorAll("button")].find((b) => b.textContent === t.retry.now)!;
    expect(tryNowBtn).toBeTruthy();

    await act(async () => {
      tryNowBtn.click();
    });
    await waitFor(() => sent.some((r) => r.do === "resume" && r.post === p5.id && r.work === null));
    await waitFor(() => !host.textContent?.includes(retryWhy(p5.error, todayLater, t.retry).line));

    // 2. Quota post (#108): shows quota + non-today date + time, and goes away by itself when retry_at clears.
    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={108} commentId={null} />
        </RuntimeProvider>,
      );
    });

    const quotaStatus = host.querySelector('[data-post] [role="status"][data-tone="calm"]')!;
    expect(quotaStatus).not.toBeNull();
    expect(quotaStatus.textContent).toContain(retryWhy(p4.error, twoDaysLater, t.retry).line);
    expect(quotaStatus.textContent).toContain(t.retry.now);

    await act(async () => {
      store.applySync({
        db: "fixture",
        rev: 201,
        reset: false,
        post: p4.id,
        rows: {
          project: [],
          member: [],
          post: [{ ...p4, rev: 201, error: null, retry_at: null }],
          comment: [],
          work: [],
          question: [],
          session: [],
        },
      });
    });
    expect(host.textContent).not.toContain(retryWhy(p4.error, twoDaysLater, t.retry).line);
  });

  it("says on Home and Post which post it waits for, and opens it", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    const waiting = sync.rows.post.find((p) => p.n === 108)!;
    const other = sync.rows.post.find((p) => p.n === 106)!;
    waiting.waits_for = other.id;
    store.applySync(sync);
    const { connection } = createMockTransport(store);
    const show = (page: React.ReactNode) =>
      act(async () => {
        root.render(
          <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>{page}</RuntimeProvider>,
        );
      });
    const t = getText();
    const zh = getText("zh");
    expect(zh.waits.line(13)).toBe("等 #13 做完");

    await show(<Home projectId={1} />);
    const row = [...host.querySelectorAll("button.post-row")].find((el) => el.textContent?.includes(waiting.title))!;
    expect(row.textContent).toContain(t.waits.line(106));

    await show(<Post projectId={1} postN={108} commentId={null} />);
    const status = host.querySelector('[data-post] [role="status"][data-tone="calm"]')!;
    expect(status.textContent).toContain(t.waits.line(106));
    expect(host.textContent).not.toContain(t.post.noComments);
    await act(async () => status.querySelector("button")!.click());
    expect(window.location.pathname).toBe("/1/106");

    await act(async () => {
      store.applySync({
        ...sync,
        rev: 300,
        reset: false,
        post: null,
        rows: {
          project: [],
          member: [],
          post: [{ ...waiting, rev: 300, waits_for: null }],
          comment: [],
          work: [],
          question: [],
          session: [],
        },
      });
    });
    expect(host.textContent).not.toContain(t.waits.line(106));
  });

  it("updates another project's rail row as work starts, finishes, and its result is read", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    sync.rows.project.push({ ...sync.rows.project[0], id: 2, name: "Second", path: "/second" });
    const other = { ...sync.rows.post[0], project: 2, id: 91, key: "other", working: [], news: false };
    const running = { ...other, id: 92, key: "running", n: 2, state: "doing" as const };
    sync.rows.post.push(other, running);
    store.applySync(sync);
    const { connection } = createMockTransport(store);
    await act(async () => root.render(<App runtime={{ store, connection, pickFolder: async () => null }} />));

    const row = host.querySelector<HTMLButtonElement>('.rail-row[title="Second"]')!;
    const dot = () => row.querySelector(`[aria-label="${getText().rail.newResult}"]`);
    const update = (posts: PostRow[]) =>
      act(() => {
        store.applySync({
          ...sync,
          reset: false,
          post: null,
          rev: ++sync.rev,
          rows: {
            project: [],
            post: posts.map((p) => ({ ...p, rev: sync.rev })),
            member: [],
            session: [],
            comment: [],
            work: [],
            question: [],
          },
        });
      });

    expect(row.querySelector("small")?.textContent).toBe("1");
    expect(row.textContent).not.toContain(getText().rail.working);
    expect(dot()).toBeNull();
    // (a post waits for the boss: that alone is said)
    update([{ ...running, working: [running.moderator] }]);
    expect(row.textContent).not.toContain(getText().rail.working);
    update([{ ...other, state: "doing", working: [other.moderator] }]);
    expect(row.textContent).toContain(getText().rail.working);
    expect(row.querySelector("small")).toBeNull();
    const solved = { ...running, state: "done" as const, result: "Ready", news: true };
    update([solved, { ...other, working: [other.moderator] }]);
    expect(dot()).not.toBeNull();
    expect(row.querySelector("small")?.textContent).toBe("1");
    update([other]);
    expect(dot()).not.toBeNull();
    update([{ ...solved, news: false, seen_at: Date.now() }]);
    expect(dot()).toBeNull();
    expect(row.querySelector("small")?.textContent).toBe("1");
  });

  it("shows missing folder notice with re-choose button across project pages, surfaces refusal message, and moves without sending resume", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    sync.rows.project[0].missing = true;
    const halted = sync.rows.post.find((p) => p.n === 104)!;
    halted.error = "spawn ENOENT";
    store.applySync(sync);

    const refusalReason = "another project already uses this folder";
    const { connection, sent } = createMockTransport(store, { refuseMoveMessage: refusalReason });
    const picks: Array<string | null> = [null, "/taken", "/moved/quattro-new"];
    const pickFolder = vi.fn(async () => picks.shift() ?? null);

    const t = getText();
    const zh = getText("zh");
    const en = getText("en");
    expect(zh.folder.missingAt("/old")).toBe("文件夹不见了：/old");
    expect(en.folder.missingAt("/old")).toBe("Folder is missing: /old");
    expect(stoppedWhy("spawn ENOENT", zh.stop, true).line).toBe("已停下 · 文件夹不见了");
    expect(stoppedWhy("spawn ENOENT", en.stop, true).line).toBe("Stopped · folder is missing");

    await act(async () => {
      root.render(<App runtime={{ store, connection, pickFolder }} />);
    });
    await waitFor(() => host.querySelector('[data-frame] > main > [role="status"]') !== null);

    // 1. Home shows top missing-folder notice with path & Choose button, and halted row says folder is missing.
    const notice = () => host.querySelector('[data-frame] > main > [role="status"]');
    expect(notice()?.textContent).toContain(t.folder.missingAt(sync.rows.project[0].path));
    expect(notice()?.querySelector("button")?.textContent).toBe(t.folder.choose);
    const row104 = [...host.querySelectorAll("button.post-row")].find((el) => el.textContent?.includes(halted.title))!;
    expect(row104.textContent).toContain(t.stop.because(t.stop.missing));
    expect(row104.textContent).not.toContain("spawn ENOENT");

    // 2. Members page also keeps the missing-folder notice visible.
    await act(async () => openMembers(1));
    expect(notice()?.textContent).toContain(t.folder.missingAt(sync.rows.project[0].path));

    // 3. Cancelling the folder picker sends nothing.
    await act(async () => {
      (notice()!.querySelector("button") as HTMLButtonElement).click();
    });
    expect(pickFolder).toHaveBeenCalledTimes(1);
    expect(sent.filter((r) => r.do === "move")).toHaveLength(0);

    // 4. Refused folder shows the core's refusal message and keeps the Choose button ready.
    await act(async () => {
      (notice()!.querySelector("button") as HTMLButtonElement).click();
    });
    await waitFor(() => notice()?.textContent?.includes(refusalReason) === true);
    expect(notice()?.querySelector("button")?.textContent).toBe(t.folder.choose);

    // 5. Opening halted Post #104 shows folder-missing status + Choose folder button (not Resume), and hides Resume in menu.
    await act(async () => openPost(1, 104));
    const stoppedEl = host.querySelector("#post-stopped")!;
    expect(stoppedEl.textContent).toContain(t.stop.because(t.stop.missing));
    expect(stoppedEl.querySelector("button")?.textContent).toBe(t.folder.choose);
    await act(async () => {
      (host.querySelector('button[aria-haspopup="menu"]') as HTMLButtonElement).click();
    });
    const menuItems = [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent);
    expect(menuItems).not.toContain(t.post.resume);

    // 6. Choosing a valid folder from the stopped bar sends move (and never resume), clears notice, and updates project name.
    await act(async () => {
      (stoppedEl.querySelector("button") as HTMLButtonElement).click();
    });
    await waitFor(() => store.getProject(1)?.missing === false);
    expect(sent.filter((r) => r.do === "move").at(-1)).toMatchObject({
      do: "move",
      project: 1,
      path: "/moved/quattro-new",
    });
    expect(sent.filter((r) => r.do === "resume")).toHaveLength(0);
    expect(notice()).toBeNull();
    expect(host.querySelector("#post-stopped")).toBeNull();
    expect(host.querySelector(".rail-row")?.textContent).toContain("quattro-new");
  });

  it("shows refusal message beside Stopped bar when moving from a halted post is refused", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    sync.rows.project[0].missing = true;
    store.applySync(sync);

    const refusalReason = "not a folder";
    const { connection } = createMockTransport(store, { refuseMoveMessage: refusalReason });

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => "/taken" }}>
          <Post projectId={1} postN={104} commentId={null} />
        </RuntimeProvider>,
      );
    });

    const stoppedEl = host.querySelector("#post-stopped")!;
    await act(async () => {
      (stoppedEl.querySelector("button") as HTMLButtonElement).click();
    });
    await waitFor(() => host.querySelector('[data-post] [role="alert"]')?.textContent === refusalReason);
  });

  it("shows review and dropped stage labels on work rows alongside their result line", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    sync.rows.work[0] = { ...sync.rows.work[0], state: "review", result: "后台改好了" };
    sync.rows.work[1] = { ...sync.rows.work[1], state: "done", dropped: true, result: "改由另一件涵盖" };
    store.applySync(sync);
    const { connection } = createMockTransport(store);

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={112} commentId={null} />
        </RuntimeProvider>,
      );
    });

    const t = getText();
    const workEls = [...host.querySelectorAll("section.work")];
    expect(workEls[0].querySelector(".work-stage")?.textContent).toBe(t.work.stage.review);
    expect(workEls[0].querySelector(".work-line")?.textContent).toBe("后台改好了");
    expect(workEls[1].querySelector(".work-stage")?.textContent).toBe(t.work.dropped);
    expect(workEls[1].querySelector(".work-line")?.textContent).toBe("改由另一件涵盖");
  });

  it("removes a project via rail context menu (mouse & keyboard), redirects active project, and handles empty state", async () => {
    const store = new Store();
    const sync = structuredClone(postFixture) as Sync;
    for (const p of sync.rows.post) {
      p.working = [];
      p.working_on = {};
    }
    sync.rows.project.push(
      { ...sync.rows.project[0], id: 2, name: "Second", path: "/second" },
      { ...sync.rows.project[0], id: 3, name: "Third", path: "/third" },
    );
    store.applySync(sync);
    const { connection, sent } = createMockTransport(store);

    const t = getText();
    const zh = getText("zh");
    const en = getText("en");
    expect(zh.removeProject.action).toBe("移除");
    expect(zh.removeProject.note).toContain("Quattro");
    expect(zh.removeProject.note).toContain("文件夹");
    expect(zh.removeProject.note).toContain("旧帖");
    expect(zh.removeProject.working(2)).toContain("2");
    expect(en.removeProject.action).toBe("Remove");
    expect(en.removeProject.note).toContain("Quattro");
    expect(en.removeProject.note).toContain("folder");
    expect(en.removeProject.working(1)).toContain("1 member is");
    expect(en.removeProject.working(3)).toContain("3 members are");

    await act(async () => {
      root.render(<App runtime={{ store, connection, pickFolder: async () => null }} />);
    });
    await waitFor(() => window.location.pathname === "/1");

    // 1. Removing a non-active project (#3) while viewing #1 leaves the current route on #1.
    const row3 = host.querySelector<HTMLButtonElement>('.rail-row[title="Third"]')!;
    await act(async () => {
      row3.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 90 }));
    });
    await act(async () => document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());
    await act(async () => {
      [...document.querySelector('[role="dialog"]')!.querySelectorAll("button")]
        .find((b) => b.textContent === t.removeProject.confirm)!
        .click();
    });
    await waitFor(() => store.getProjectIds().length === 2);
    expect(window.location.pathname).toBe("/1");

    // 2. Open a post in #1, right-click active project #1 -> opens menu -> click Remove -> shows dialog explaining folder & old posts.
    await act(async () => openPost(1, 104));
    expect(window.location.pathname).toBe("/1/104");
    const row1 = host.querySelector<HTMLButtonElement>('.rail-row[title="Quattro"]')!;
    await act(async () => {
      row1.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 60 }));
    });
    const removeItem = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    expect(removeItem.textContent).toBe(t.removeProject.action);
    await act(async () => removeItem.click());

    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain(t.removeProject.title("Quattro"));
    expect(dialog.textContent).toContain(t.removeProject.note);
    const confirmBtn = [...dialog.querySelectorAll("button")].find((b) => b.textContent === t.removeProject.confirm)!;
    await act(async () => confirmBtn.click());

    await waitFor(() => store.getProjectIds().length === 1);
    expect(sent.at(-1)).toMatchObject({ do: "remove", project: 1, stop: false });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    // Active project #1 was removed -> redirected to remaining project #2.
    await waitFor(() => window.location.pathname === "/2");

    // 3. Open menu on last project #2 via keyboard (Shift+F10) and remove -> lands on empty page `/`.
    const row2 = host.querySelector<HTMLButtonElement>('.rail-row[title="Second"]')!;
    await act(async () => {
      row2.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }));
    });
    const removeItem2 = document.querySelector<HTMLButtonElement>('[role="menuitem"]')!;
    await act(async () => removeItem2.click());

    const dialog2 = document.querySelector('[role="dialog"]')!;
    const confirmBtn2 = [...dialog2.querySelectorAll("button")].find((b) => b.textContent === t.removeProject.confirm)!;
    await act(async () => confirmBtn2.click());

    await waitFor(() => store.getProjectIds().length === 0);
    await waitFor(() => window.location.pathname === "/");
    expect(host.textContent).toContain(t.empty.noProjects);
  });

  it("warns with working member count and sends stop=true, and re-asks on backend conflict for queued work", async () => {
    // Part A: visibly working members in store -> dialog warns immediately with count and sends stop=true on confirm.
    const storeA = new Store();
    const syncA = structuredClone(postFixture) as Sync;
    storeA.applySync(syncA);
    const workingCount = storeA.getWorkingPosts(1).size;
    expect(workingCount).toBeGreaterThan(0);
    const transportA = createMockTransport(storeA);
    const t = getText();

    await act(async () => {
      root.render(<App runtime={{ store: storeA, connection: transportA.connection, pickFolder: async () => null }} />);
    });
    const rowA = host.querySelector<HTMLButtonElement>('.rail-row[title="Quattro"]')!;
    await act(async () => {
      rowA.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 30 }));
    });
    await act(async () => document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());

    const dialogA = document.querySelector('[role="dialog"]')!;
    expect(dialogA.textContent).toContain(t.removeProject.note);
    expect(dialogA.textContent).toContain(t.removeProject.working(workingCount));
    const stopBtnA = [...dialogA.querySelectorAll("button")].find(
      (b) => b.textContent === t.removeProject.stopAndConfirm,
    )!;
    await act(async () => stopBtnA.click());
    await waitFor(() => storeA.getProjectIds().length === 0);
    expect(transportA.sent.at(-1)).toMatchObject({ do: "remove", project: 1, stop: true });

    // Part B: appears idle in store -> sends stop=false -> backend refuses with conflict ("2 members working or queued")
    // -> dialog asks boss again with count 2 -> only after second confirm sends stop=true.
    _resetRouteForTests({ page: "empty" });
    const storeB = new Store();
    const syncB = structuredClone(postFixture) as Sync;
    for (const p of syncB.rows.post) {
      p.working = [];
      p.working_on = {};
    }
    storeB.applySync(syncB);
    const transportB = createMockTransport(storeB, { refuseRemoveConflict: "2 members working or queued" });

    await act(async () => {
      root.render(<App runtime={{ store: storeB, connection: transportB.connection, pickFolder: async () => null }} />);
    });
    const rowB = host.querySelector<HTMLButtonElement>('.rail-row[title="Quattro"]')!;
    await act(async () => {
      rowB.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 30 }));
    });
    await act(async () => document.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());

    const dialogB = document.querySelector('[role="dialog"]')!;
    expect(dialogB.textContent).not.toContain(t.removeProject.working(2));
    const firstConfirm = [...dialogB.querySelectorAll("button")].find(
      (b) => b.textContent === t.removeProject.confirm,
    )!;
    await act(async () => firstConfirm.click());

    // Dialog stays open and now warns about 2 members working, waiting for boss's second confirmation.
    await waitFor(
      () => document.querySelector('[role="dialog"]')?.textContent?.includes(t.removeProject.working(2)) === true,
    );
    expect(transportB.sent.filter((r) => r.do === "remove")).toEqual([
      expect.objectContaining({ do: "remove", project: 1, stop: false }),
    ]);
    expect(storeB.getProjectIds()).toEqual([1]);

    const secondConfirm = [...document.querySelector('[role="dialog"]')!.querySelectorAll("button")].find(
      (b) => b.textContent === t.removeProject.stopAndConfirm,
    )!;
    await act(async () => secondConfirm.click());

    await waitFor(() => storeB.getProjectIds().length === 0);
    expect(transportB.sent.filter((r) => r.do === "remove")).toEqual([
      expect.objectContaining({ do: "remove", project: 1, stop: false }),
      expect.objectContaining({ do: "remove", project: 1, stop: true }),
    ]);
  });

  it("unsubscribes watchPost(null) when leaving a post page", async () => {
    const store = new Store();
    store.applySync(structuredClone(postFixture) as Sync);
    const transport = createMockTransport(store);
    const watchSpy = vi.spyOn(transport.connection, "watchPost");

    _resetRouteForTests({ page: "home", project: 1 });
    await act(async () => {
      root.render(<App runtime={{ store, connection: transport.connection, pickFolder: async () => null }} />);
    });

    await act(async () => openPost(1, 112));
    expect(watchSpy).toHaveBeenCalledWith(1);

    // Leaving the post unmounts Post and sends watchPost(null) so core stops streaming that post.
    await act(async () => host.querySelector<HTMLButtonElement>("button.back")!.click());
    expect(watchSpy.mock.calls.at(-1)).toEqual([null]);
  });

  it("marks solved posts with todo on Home, filters to only those posts, and lets the boss tick them off in Post", async () => {
    const t = getText();
    const store = new Store();
    const base = structuredClone(postFixture) as Sync;
    const solvedWithTodoNews = base.rows.post.find((p) => p.n === 110)!;
    solvedWithTodoNews.todo = "在真 Mac 上试一遍通知";
    solvedWithTodoNews.news = true;
    solvedWithTodoNews.fresh = 2;
    const solvedWithTodoDone = base.rows.post.find((p) => p.n === 98)!;
    solvedWithTodoDone.todo = "补做安装包签名";
    solvedWithTodoDone.news = false;
    solvedWithTodoDone.fresh = 0;
    base.rows.post.push({
      ...solvedWithTodoDone,
      id: 97,
      key: "done-97",
      n: 97,
      title: "普通已解决帖子",
      todo: null,
      active_at: solvedWithTodoDone.active_at - 60000,
    });

    store.applySync(base);
    const { connection, sent } = createMockTransport(store);

    _resetRouteForTests({ page: "home", project: 1 });
    await act(async () => {
      root.render(<App runtime={{ store, connection, pickFolder: async () => null }} />);
    });

    // Home rows mark 「还差你一步」 on solved posts with todo (alone or alongside fresh count), and not on plain solved posts.
    const row110 = [...host.querySelectorAll("button.post-row")].find((r) => r.textContent?.includes("#110"))!;
    const row98 = [...host.querySelectorAll("button.post-row")].find((r) => r.textContent?.includes("#98"))!;
    const row97 = [...host.querySelectorAll("button.post-row")].find((r) => r.textContent?.includes("#97"))!;
    expect(row110.querySelector(".post-title small")?.textContent).toBe(`${t.home.todo} · ${t.home.fresh(2)}`);
    expect(row98.querySelector(".post-title small")?.textContent).toBe(t.home.todo);
    expect(row97.querySelector(".post-title small")).toBeNull();

    // Filter button shows count and toggles to show only todo posts.
    const filterBtn = () =>
      [...host.querySelectorAll<HTMLButtonElement>(".page-tools button")].find((b) =>
        b.textContent?.startsWith(t.home.todo),
      );
    expect(filterBtn()?.textContent).toBe(t.home.todoFilter(2));
    expect(filterBtn()?.getAttribute("data-tone")).toBe("plain");

    await act(async () => filterBtn()!.click());
    expect(filterBtn()?.getAttribute("data-tone")).toBe("primary");
    const filteredRows = [...host.querySelectorAll<HTMLButtonElement>("button.post-row")];
    expect(filteredRows.length).toBe(2);
    expect(filteredRows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("#110"),
      expect.stringContaining("#98"),
    ]);

    // Open #98, see what is left and tick it off.
    await act(async () => filteredRows[1].click());
    const status = host.querySelector<HTMLElement>('[data-post] > article > [role="status"]')!;
    expect(status.textContent).toContain(t.post.todo("补做安装包签名"));
    const tickBtn = [...status.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === t.post.tickTodo,
    )!;
    await act(async () => tickBtn.click());

    await waitFor(() => store.getPost(solvedWithTodoDone.id)?.todo === null);
    expect(sent).toContainEqual(expect.objectContaining({ do: "ticked", post: solvedWithTodoDone.id }));
    // Post stays solved with its result, and the todo bar disappears.
    expect(store.getPost(solvedWithTodoDone.id)?.state).toBe("done");
    expect(host.querySelector("[data-post] [data-result]")?.textContent).toBe(solvedWithTodoDone.result);
    expect(host.querySelector('[data-post] > article > [role="status"]')).toBeNull();

    // Returning to Home keeps the todo filter active and now lists only #110.
    await act(async () => host.querySelector<HTMLButtonElement>("button.back")!.click());
    expect(filterBtn()?.textContent).toBe(t.home.todoFilter(1));
    expect(filterBtn()?.getAttribute("data-tone")).toBe("primary");
    const remainingRows = [...host.querySelectorAll<HTMLButtonElement>("button.post-row")];
    expect(remainingRows.length).toBe(1);
    expect(remainingRows[0].textContent).toContain("#110");

    // Tick off #110 too -> returning to Home shows the empty todo state with a button back to all posts.
    await act(async () => remainingRows[0].click());
    const tick110 = [
      ...host.querySelectorAll<HTMLButtonElement>('[data-post] > article > [role="status"] button'),
    ].find((b) => b.textContent === t.post.tickTodo)!;
    await act(async () => tick110.click());
    await waitFor(() => store.getPost(solvedWithTodoNews.id)?.todo === null);

    await act(async () => host.querySelector<HTMLButtonElement>("button.back")!.click());
    expect(host.querySelector("[data-empty]")?.textContent).toContain(t.home.noTodoPosts);
    const showAllBtn = host.querySelector<HTMLButtonElement>("[data-empty] button")!;
    expect(showAllBtn.textContent).toBe(t.home.allPosts);
    await act(async () => showAllBtn.click());
    // With 0 todo posts and filter off, the filter button hides and all posts show again.
    expect(filterBtn()).toBeUndefined();
    expect(host.querySelectorAll("button.post-row").length).toBeGreaterThan(2);
  });

  it("shows an error and lets the boss retry when ticking off a post todo is refused", async () => {
    const t = getText();
    const store = new Store();
    const base = structuredClone(postFixture) as Sync;
    const target = base.rows.post.find((p) => p.n === 98)!;
    target.todo = "补做安装包签名";
    store.applySync(base);
    const { connection } = createMockTransport(store, { refuseFirst: true });

    await act(async () => {
      root.render(
        <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
          <Post projectId={1} postN={98} commentId={null} />
        </RuntimeProvider>,
      );
    });

    const getTickBtn = () =>
      [...host.querySelectorAll<HTMLButtonElement>('[data-post] > article > [role="status"] button')].find(
        (b) => b.textContent === t.post.tickTodo,
      )!;
    await act(async () => getTickBtn().click());
    await waitFor(() => host.querySelector('[data-post] [role="alert"]')?.textContent === t.refusal.invalid);
    expect(getTickBtn().disabled).toBe(false);

    // Retry succeeds and clears the todo bar.
    await act(async () => getTickBtn().click());
    await waitFor(() => store.getPost(target.id)?.todo === null);
    expect(host.querySelector('[data-post] > article > [role="status"]')).toBeNull();
  });
});
