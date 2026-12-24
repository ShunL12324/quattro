// @vitest-environment happy-dom
import type { Comment, Id, Post as PostRow, Session, Sync, Work } from "@quattro/contract";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Connection } from "../connection.ts";
import { getText, RuntimeProvider, Store } from "../hooks.tsx";
import { _resetRouteForTests, getRoute } from "../route.ts";
import { awayFacts, firstLine, usageOf } from "./away.ts";
import { Post } from "./Post.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const post = (change: Partial<PostRow> = {}): PostRow => ({
  id: 1,
  rev: 1,
  key: "p",
  project: 1,
  n: 7,
  title: "Limits",
  section: null,
  body: "How long can it be?",
  author: null,
  moderator: 1,
  origin: null,
  joined: null,
  newer: null,
  state: "doing",
  error: null,
  retry_at: null,
  waits_for: null,
  result: null,
  todo: null,
  last: null,
  news: false,
  fresh: 0,
  seen_at: 100,
  working: [],
  working_on: {},
  work: [],
  created_at: 10,
  active_at: 200,
  done_at: null,
  ...change,
});
const comment = (id: Id, author: Id | null, created_at: number, change: Partial<Comment> = {}): Comment => ({
  id,
  rev: 1,
  key: `c${id}`,
  post: 1,
  parent: null,
  author,
  body: `Comment ${id}`,
  created_at,
  ...change,
});
const work = (id: Id, done_at: number | null, change: Partial<Work> = {}): Work => ({
  id,
  rev: 1,
  post: 1,
  title: `Piece ${id}`,
  owner: 2,
  helpers: [],
  after: [],
  state: done_at === null ? "doing" : "done",
  result: done_at === null ? null : `Result ${id}`,
  done_at,
  stopped: false,
  dropped: false,
  last: null,
  branch: null,
  ...change,
});
const branch = (paths: string[], files = paths.length, merged = true) => ({
  name: "b",
  into: "main",
  files,
  added: 1,
  removed: 1,
  paths,
  folder: null,
  merged,
});
const session = (id: Id, member: Id, change: Partial<Session> = {}): Session => ({
  id,
  rev: 1,
  post: 1,
  member,
  state: "resting",
  work: null,
  error: null,
  tokens: { input: 0, cached: 0, output: 0 },
  changed: [],
  ...change,
});
const none = { comments: [], works: [], questions: [], sessions: [] };
const away = { from: 100, to: 300 };

describe("what happened while the boss was away", () => {
  it("is nothing when nothing new came, whatever waits", () => {
    const question = {
      id: 3,
      rev: 1,
      post: 1,
      work: null,
      options: [],
      best: null,
      state: "open" as const,
      picked: null,
      answer: null,
    };
    const rows = {
      ...none,
      comments: [comment(2, 1, 100), comment(3, 1, 90), comment(4, null, 200)],
      works: [work(2, 100), work(5, null)],
      questions: [question],
      sessions: [session(1, 1, { changed: [{ path: "a.ts", at: 100 }] })],
    };
    expect(awayFacts(post({ state: "asking" }), rows, away)).toEqual([]);
    // once something is, what waits from before comes first
    const more = { ...rows, comments: [...rows.comments, comment(6, 2, 101)] };
    const facts = awayFacts(post({ state: "asking" }), more, away);
    expect(facts.map((f) => [f.kind, f.to])).toEqual([
      ["asks", { comment: 3 }],
      ["said", { comment: 6 }],
    ]);
  });

  it("tells who finished what, with the files that went in, in the order it happened", () => {
    const facts = awayFacts(
      post({ done_at: 250, result: "All in", state: "done" }),
      {
        ...none,
        comments: [comment(9, 1, 180)],
        works: [
          work(1, 220, { branch: branch(["a.ts", "b.ts"], 5) }),
          work(2, 150, { state: "review", branch: branch(["c.ts"], 1, false) }),
          work(3, 160, { dropped: true, branch: branch(["d.ts"], 1, false) }),
          work(4, 170, { branch: branch([], 3) }),
          work(5, 301),
        ],
        sessions: [
          session(1, 1, {
            changed: [
              { path: "old.ts", at: 99 },
              { path: "x.ts", at: 170 },
            ],
          }),
        ],
      },
      away,
    );
    expect(facts.map((f) => [f.kind, f.title, f.by, f.files, f.unnamed])).toEqual([
      ["solved", undefined, [1], undefined, undefined],
      ["toMerge", "Piece 2", [2], undefined, 0],
      ["dropped", "Piece 3", [], undefined, 0],
      // (merged before names were kept: none is made up)
      ["did", "Piece 4", [2], [], 0],
      ["did", "Piece 1", [2], ["a.ts", "b.ts"], 3],
      ["committed", undefined, [1], ["x.ts"], undefined],
      ["said", undefined, [1], undefined, undefined],
    ]);
    expect(facts.find((f) => f.kind === "committed")?.to).toEqual({ comment: 9 });
  });

  it("takes all of a post never looked at as new, and says why it stopped", () => {
    const rows = { ...none, comments: [comment(2, 1, 20), comment(3, 2, 25, { parent: 2 })], works: [work(2, 30)] };
    const facts = awayFacts(post({ seen_at: null, state: "halted" }), rows, { from: null, to: null });
    expect(facts.map((f) => f.kind)).toEqual(["stopped", "did", "said"]);
    expect(facts.find((f) => f.kind === "said")?.count).toBe(1);
  });

  it("drops repeated results on solved, joined, and ended works while keeping files, and excludes listed comments from said", () => {
    const q = {
      id: 6,
      rev: 1,
      post: 1,
      work: 3,
      options: ["A", "B"],
      best: 0,
      state: "open" as const,
      picked: null,
      answer: null,
    };
    // Question #6 is the only new comment: still shown as asks, without a redundant "1 new reply" row
    const onlyAsk = awayFacts(
      post({ state: "asking" }),
      { ...none, comments: [comment(6, 1, 150, { body: "Pick A or B" })], questions: [q] },
      away,
    );
    expect(onlyAsk.map((f) => [f.kind, f.line, f.question])).toEqual([["asks", "Pick A or B", 6]]);

    // Ended work root comment #2 and open question #6 are not double-counted in said; only reply #7 counts
    const mixed = awayFacts(
      post({ state: "asking", done_at: 250, result: "Post result" }),
      {
        ...none,
        comments: [
          comment(2, 1, 120, { body: "Start work 2" }),
          comment(6, 1, 150, { body: "Pick A or B" }),
          comment(7, 2, 180, { parent: 2, body: "Other reply" }),
        ],
        works: [work(2, 200, { result: "Work 2 result", branch: branch(["a.ts"]) })],
        questions: [q],
      },
      away,
    );
    expect(mixed.map((f) => [f.kind, f.line, f.files, f.count])).toEqual([
      ["asks", "Pick A or B", undefined, undefined],
      ["solved", undefined, undefined, undefined],
      ["did", undefined, ["a.ts"], undefined],
      ["said", undefined, undefined, 1],
    ]);
  });

  it("shows a text by its first line, without marks", () => {
    expect(firstLine("\n## **Two** ways\nmore")).toBe("Two ways");
    expect(firstLine("---\n- [x](http://a) `b`")).toBe("x b");
    expect(firstLine("snake_case 5 * 3")).toBe("snake_case 5 * 3");
    expect(firstLine("```ts\n__init__.py\n```")).toBe("__init__.py");
  });
});

describe("what a post used", () => {
  it("keeps what is read again out of the sum, most first", () => {
    const used = usageOf([
      session(1, 1, { tokens: { input: 10, cached: 9000, output: 5 } }),
      session(2, 2),
      session(3, 3, { tokens: { input: 60, cached: 100, output: 25 } }),
    ]);
    expect([used.fresh, used.cached]).toEqual([100, 9100]);
    expect(used.rows.map((r) => [r.member, r.fresh])).toEqual([
      [3, 85],
      [1, 15],
    ]);
  });

  it("says amounts as people do", () => {
    const say = (locale: "zh" | "en", ns: number[]) => ns.map(getText(locale).usage.amount);
    expect(say("zh", [0, 3200, 9999, 12_345, 1_234_567, 99_999_999])).toEqual([
      "0",
      "3200",
      "1 万",
      "1.2 万",
      "123 万",
      "1 亿",
    ]);
    expect(say("en", [999, 3249, 999_999, 1_250_000])).toEqual(["999", "3.2K", "1M", "1.3M"]);
    expect([0, 0.001, 0.5, 1].map(getText("en").usage.share)).toEqual(["0%", "<1%", "50%", "100%"]);
  });
});

describe("the page after a day away", () => {
  let host: HTMLDivElement;
  let root: Root;
  const t = getText();
  beforeEach(() => {
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    localStorage.clear();
    _resetRouteForTests({ page: "home", project: 1 });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
  });

  /** A core where looking at the post at 300 is written down at once. */
  function open(row: PostRow, rows: Partial<Sync["rows"]>) {
    const store = new Store();
    let rev = 1;
    const sync = (change: Partial<Sync["rows"]>) =>
      store.applySync({
        db: "d",
        rev: ++rev,
        reset: false,
        post: 1,
        rows: { project: [], member: [], post: [], comment: [], work: [], question: [], session: [], ...change },
      });
    const member = (id: Id, name: string, of: Id | null) => ({
      ...{ id, rev: 1, project: 1, name, form: "coil", engine: "claude" as const, model: null },
      ...{ role: null, post: of, left: false },
    });
    sync({
      project: [{ id: 1, rev: 1, name: "q", path: "/q", missing: false, sections: [] }],
      member: [member(1, "vic", 1), member(2, "kai", null)],
      post: [row],
      ...rows,
    });
    const connection = new Connection(store, {
      resolveTarget: async () => ({ url: "http://127.0.0.1:1", token: "t" }),
      storageKey: null,
    });
    vi.spyOn(connection, "seen").mockImplementation(async () => {
      sync({ post: [{ ...store.getPost(1)!, rev, news: false, seen_at: 300 }] });
    });
    store.setConnection({ state: "live" });
    const show = (there: boolean) =>
      act(async () => {
        root.render(
          <RuntimeProvider runtime={{ store, connection, pickFolder: async () => null }}>
            {there && <Post projectId={1} postN={7} commentId={null} />}
          </RuntimeProvider>,
        );
      });
    return { store, connection, sync, show };
  }
  const panel = () => host.querySelector(".away");
  const click = (el: Element | null | undefined) => act(async () => (el as HTMLButtonElement).click());

  it("folds, unfolds, leads to each thing, and is not there again", async () => {
    const paths = Array.from({ length: 8 }, (_, i) => `src/f${i}.ts`);
    const { sync, show } = open(post(), {
      comment: [comment(1, 1, 50), comment(2, 2, 150, { parent: 1 })],
      work: [work(1, 200, { branch: branch(paths) })],
      session: [session(1, 2, { tokens: { input: 20_000, cached: 900_000, output: 5000 } })],
    });
    await show(true);
    const items = () => [...host.querySelectorAll(".away-item")];
    expect(items().map((i) => i.querySelector("button > span")?.textContent)).toEqual([
      `kai ${t.away.did("Piece 1")}`,
      `kai ${t.away.said(1)}`,
    ]);
    expect(items()[0].textContent).not.toContain("Result 1");
    expect(items()[0].querySelectorAll("code")).toHaveLength(6);
    await click(items()[0].querySelector("button.away-more"));
    expect([...items()[0].querySelectorAll("code")].map((c) => c.textContent)).toEqual(paths);

    await click(items()[0].querySelector("button"));
    expect(getRoute()).toMatchObject({ page: "post", postN: 7, comment: 1 });

    // what comes while the boss is there they see come
    await act(async () => sync({ comment: [comment(3, 2, 400, { parent: 1 })] }));
    expect(items()).toHaveLength(2);

    const head = () => host.querySelector(".away-head");
    await click(head());
    expect(head()?.getAttribute("aria-expanded")).toBe("false");
    expect(items()).toHaveLength(0);
    await click(head());
    expect(items()).toHaveLength(2);

    expect(host.querySelector("aside .usage-total")?.textContent).toContain(t.usage.amount(25_000));
    expect(host.querySelector<HTMLElement>("aside .usage-total")?.title).toBe(t.usage.reread(t.usage.amount(900_000)));

    // left and opened again
    await show(false);
    await act(async () => sync({ comment: [comment(3, 2, 250, { parent: 1 })] }));
    await show(true);
    expect(host.querySelector("[data-post]")).not.toBeNull();
    expect(panel()).toBeNull();
  });

  it("is not there without anything new; is there for a post never opened", async () => {
    const quiet = open(post(), { comment: [comment(1, 1, 50), comment(2, null, 150)], session: [session(1, 1)] });
    await quiet.show(true);
    expect(host.querySelector("[data-post]")).not.toBeNull();
    expect(panel()).toBeNull();
    expect(host.querySelector("aside .usage-total")).toBeNull();
    await quiet.show(false);

    const fresh = open(post({ seen_at: null }), { comment: [comment(1, 1, 50)] });
    await fresh.show(true);
    expect(panel()?.textContent).toContain(t.away.said(1));
  });

  it("says the folder is missing on a stopped fact when the project folder cannot be found", async () => {
    const missing = open(post({ seen_at: null, state: "halted", error: "spawn ENOENT" }), {
      project: [{ id: 1, rev: 1, name: "q", path: "/q", missing: true, sections: [] }],
      comment: [comment(1, 1, 50)],
      session: [session(1, 1, { state: "halted" })],
    });
    await missing.show(true);
    expect(panel()?.textContent).toContain(t.stop.because(t.stop.missing));
    expect(panel()?.textContent).not.toContain("spawn ENOENT");
    // (a word from the boss would not make them go on)
    const people = host.querySelector("aside")?.textContent;
    expect(people).toContain(t.folder.missing);
    expect(people).not.toContain(t.post.halted);
  });

  it("tells the first of many things, what waits always, and the rest when asked", async () => {
    const works = Array.from({ length: 12 }, (_, i) => work(i + 1, 200 + i, { branch: branch(["a", "b", "c", "d"]) }));
    const { show } = open(post(), { work: works });
    await show(true);
    const items = () => host.querySelectorAll(".away-item");
    expect(items()).toHaveLength(8);
    expect(items()[0].querySelectorAll("code")).toHaveLength(2);
    const more = host.querySelector(".away > .away-more");
    expect(more?.textContent).toBe(t.away.more(4));
    await click(more);
    expect(items()).toHaveLength(12);
    expect(host.querySelector(".away > .away-more")).toBeNull();
  });

  it("tells what came while the post was left open and the boss was away, not when they only looked elsewhere", async () => {
    const { sync, show } = open(post(), { comment: [comment(1, 1, 50)] });
    await show(true);
    expect(panel()).toBeNull();

    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const leaveFor = async (minutes: number, id: Id) => {
      vi.mocked(document.hasFocus).mockReturnValue(false);
      await act(async () => void window.dispatchEvent(new Event("blur")));
      await act(async () =>
        sync({ comment: [comment(id, 1, 300 + id)], post: [post({ rev: 50 + id, seen_at: 300, news: true })] }),
      );
      now += minutes * 60_000;
      vi.mocked(document.hasFocus).mockReturnValue(true);
      await act(async () => void window.dispatchEvent(new Event("focus")));
    };
    await leaveFor(1, 2);
    expect(panel()).toBeNull();
    await leaveFor(60, 3);
    expect(panel()?.textContent).toContain(t.away.title);
  });

  it("shows question options right inside the away item, answers in place, and reports refusal", async () => {
    const question = {
      id: 6,
      rev: 1,
      post: 1,
      work: null,
      options: ["回复时写编号", "先切换到那台电脑"],
      best: 0,
      state: "open" as const,
      picked: null,
      answer: null,
    };
    const { connection, sync, show } = open(post({ state: "asking" }), {
      comment: [comment(6, 1, 150, { body: "@boss 两种都能做，选一种就行。" })],
      question: [question],
    });
    let failOnce = true;
    const answerSpy = vi.spyOn(connection, "answer").mockImplementation(async (qId, option) => {
      if (failOnce) {
        failOnce = false;
        throw new Error("boom");
      }
      sync({
        post: [post({ state: "doing", seen_at: 300 })],
        question: [{ ...question, id: qId, rev: 2, state: "answered", picked: option, answer: 7 }],
      });
      return { rev: 2, id: 7 };
    });

    await show(true);
    const items = () => [...host.querySelectorAll(".away-item")];
    // Only the open question arrived -> no redundant "1 条新回复" row
    expect(items()).toHaveLength(1);
    const opts = () => [...items()[0].querySelectorAll(".away-extra .ask .options > button")];
    expect(opts()).toHaveLength(2);
    expect(opts()[0].getAttribute("data-best")).toBe("true");

    // Failed pick keeps options visible and shows error in place
    await click(opts()[1]);
    expect(items()[0].querySelector('.away-extra [role="alert"]')).not.toBeNull();
    expect(opts()).toHaveLength(2);

    // Succeeding pick answers directly and switches to picked confirmation without jumping away
    await click(opts()[0]);
    expect(answerSpy).toHaveBeenLastCalledWith(6, 0, null);
    expect(items()[0].getAttribute("data-stage")).toBe("done");
    expect(items()[0].querySelector(".away-extra [data-picked]")?.textContent).toContain("回复时写编号");
    expect(opts()).toHaveLength(0);
  });
});
