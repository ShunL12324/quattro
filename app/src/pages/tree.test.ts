import type { Id, Post, Session, Work } from "@quattro/contract";
import { describe, expect, it } from "vitest";

import {
  hasBranchChange,
  isCommentFresh,
  postHeadTitle,
  postTone,
  summarizePostChanges,
  workHasFresh,
  workLine,
  workOwnerLight,
} from "./format.ts";
import {
  buildPostSegments,
  collectOrdinaryIds,
  collectSubtreeIds,
  computeInitialOpenWorks,
  expandHidden,
  INITIAL_OPEN_LIMIT,
  initialOpenSet,
  mergeOpenSet,
  rootOf,
} from "./tree.ts";

function buildFixture600() {
  const ids: Id[] = [];
  const parentOf = new Map<Id, Id | null>();
  const childrenByParent = new Map<Id | null, Id[]>();
  const add = (id: Id, parent: Id | null) => {
    ids.push(id);
    parentOf.set(id, parent);
    let list = childrenByParent.get(parent);
    if (!list) childrenByParent.set(parent, (list = []));
    list.push(id);
  };
  let nextId = 1;
  for (let r = 0; r < 60; r++) {
    const rootId = nextId++;
    add(rootId, null);
    let parent = rootId;
    for (let d = 0; d < 9; d++) {
      const cid = nextId++;
      add(cid, parent);
      parent = cid;
    }
  }
  return { ids, parentOf, childrenByParent, add };
}

describe("comment open-set tree helpers", () => {
  it("opens all comments when total <= INITIAL_OPEN_LIMIT", () => {
    const ids = [1, 2, 3, 4];
    const parentOf = new Map<Id, Id | null>([
      [1, null],
      [2, 1],
      [3, 2],
      [4, null],
    ]);
    const open = initialOpenSet(ids, parentOf);
    expect(open).toEqual(new Set([1, 2, 3, 4]));
  });

  it("keeps deep new replies inside old branches open on reopen and never closes already-open branches", () => {
    const { ids, parentOf, add } = buildFixture600();
    add(601, 10);
    add(602, 601);

    const reopened = initialOpenSet(ids, parentOf);
    expect(reopened.has(602)).toBe(true);
    expect(reopened.has(601)).toBe(true);
    expect(reopened.has(10)).toBe(true);
    expect(reopened.has(1)).toBe(true);
    expect(reopened.has(11)).toBe(false);

    add(603, 20);
    const updated = mergeOpenSet(reopened, { ids, prevMaxId: 602, parentOf });
    expect(updated.has(603)).toBe(true);
    expect(updated.has(11)).toBe(true);
    expect(updated.has(1)).toBe(true);
    expect(updated.has(523)).toBe(true);
    expect(updated.size).toBeGreaterThan(reopened.size);
  });

  it("expands focusId ancestors and manually expanded hidden subtrees monotonically", () => {
    const { ids, parentOf, childrenByParent } = buildFixture600();
    const initial = initialOpenSet(ids, parentOf);
    expect(initial.size).toBe(INITIAL_OPEN_LIMIT);
    expect(initial.has(5)).toBe(false);

    const focused = mergeOpenSet(initial, { ids, prevMaxId: 600, parentOf, focusId: 5 });
    expect(focused.has(5)).toBe(true);
    expect(focused.has(4)).toBe(true);
    expect(focused.has(1)).toBe(true);
    expect(focused.has(6)).toBe(false);

    const expanded = expandHidden(focused, [6], childrenByParent);
    expect(expanded.has(6)).toBe(true);
    expect(expanded.has(10)).toBe(true);
  });

  it("interleaves pieces of work and consecutive ordinary root comments in ascending id order", () => {
    expect(buildPostSegments([1, 2, 3, 4, 5, 6], [2, 5])).toEqual([
      { kind: "tree", rootIds: [1] },
      { kind: "work", id: 2 },
      { kind: "tree", rootIds: [3, 4] },
      { kind: "work", id: 5 },
      { kind: "tree", rootIds: [6] },
    ]);
    expect(buildPostSegments([1, 2, 3, 7, 13], [1, 2, 3, 7, 13])).toEqual([
      { kind: "work", id: 1 },
      { kind: "work", id: 2 },
      { kind: "work", id: 3 },
      { kind: "work", id: 7 },
      { kind: "work", id: 13 },
    ]);
    expect(buildPostSegments([1, 2, 3], [])).toEqual([{ kind: "tree", rootIds: [1, 2, 3] }]);
  });

  it("computes rootOf, subtree ids, and ordinary ids excluding folded work subtrees", () => {
    const parentOf = new Map<Id, Id | null>([
      [1, null],
      [2, 1],
      [3, 2],
      [10, null],
      [11, 10],
    ]);
    const children = new Map<Id | null, Id[]>([
      [null, [1, 10]],
      [1, [2]],
      [2, [3]],
      [10, [11]],
    ]);
    expect(rootOf(3, parentOf)).toBe(1);
    expect(rootOf(1, parentOf)).toBe(1);
    expect(rootOf(999, parentOf)).toBeNull();
    expect(collectSubtreeIds(1, children)).toEqual([1, 2, 3]);
    expect(collectOrdinaryIds([1, 10], new Set([1]), [1, 2, 3, 10, 11], children)).toEqual([10, 11]);
  });

  it("computes initial open works per README rules (focus, only not-done, not-done with boss comment)", () => {
    const parentOf = new Map<Id, Id | null>([
      [1, null],
      [2, null],
      [3, null],
      [4, 3],
      [7, null],
      [8, 7],
      [9, 8],
      [13, null],
    ]);
    const works: Pick<Work, "id" | "state">[] = [
      { id: 1, state: "done" },
      { id: 2, state: "done" },
      { id: 3, state: "doing" },
      { id: 7, state: "doing" },
      { id: 13, state: "waiting" },
    ];

    // Boss wrote #9 under work #7 -> only #7 opens initially
    expect(computeInitialOpenWorks({ works, parentOf, bossCommentIds: [9], focusId: null })).toEqual(new Set([7]));

    // Address points to #4 (under work #3) -> #3 opens alongside #7
    expect(computeInitialOpenWorks({ works, parentOf, bossCommentIds: [9], focusId: 4 })).toEqual(new Set([3, 7]));

    // Address points directly to folded done work #1 -> #1 opens
    expect(computeInitialOpenWorks({ works, parentOf, bossCommentIds: [], focusId: 1 })).toEqual(new Set([1]));

    // Only one not-done piece -> opens even without boss comment or focus
    const singleActive: Pick<Work, "id" | "state">[] = [
      { id: 1, state: "done" },
      { id: 3, state: "review" },
      { id: 7, state: "done" },
    ];
    expect(computeInitialOpenWorks({ works: singleActive, parentOf, bossCommentIds: [], focusId: null })).toEqual(
      new Set([3]),
    );

    // Asking piece opens automatically alongside boss-commented piece
    const withAsking: Pick<Work, "id" | "state">[] = [
      { id: 1, state: "done" },
      { id: 2, state: "done" },
      { id: 3, state: "asking" },
      { id: 7, state: "doing" },
      { id: 13, state: "waiting" },
    ];
    expect(computeInitialOpenWorks({ works: withAsking, parentOf, bossCommentIds: [9], focusId: null })).toEqual(
      new Set([3, 7]),
    );

    // Boss wrote in a done work -> stays folded because it is done
    const allDone: Pick<Work, "id" | "state">[] = [
      { id: 1, state: "done" },
      { id: 7, state: "done" },
    ];
    expect(computeInitialOpenWorks({ works: allDone, parentOf, bossCommentIds: [9], focusId: null })).toEqual(
      new Set(),
    );
  });
});

describe("format helpers for Step 2", () => {
  it("omits PostHead title while the body begins with it (including 120-char core truncation ending with …)", () => {
    expect(postHeadTitle({ title: "搜索结果点进去", body: "搜索结果点进去" } as Post)).toBeUndefined();
    expect(postHeadTitle({ title: "第一行", body: "  第一行\n第二行补充" } as Post)).toBeUndefined();
    const longBody = "这是一段超过一百二十个字的长开帖说明".repeat(10);
    const truncatedTitle = `${longBody.slice(0, 120)}…`;
    expect(postHeadTitle({ title: truncatedTitle, body: longBody } as Post)).toBeUndefined();
    expect(postHeadTitle({ title: "修复远程连接…", body: "在外面常要看 Mac 上的进展" } as Post)).toBe("修复远程连接…");
    expect(postHeadTitle({ title: "微信也能看到远程电脑", body: "在外面常要看 Mac 上的进展" } as Post)).toBe(
      "微信也能看到远程电脑",
    );
  });

  it("computes piece owner light, line, and branch totals", () => {
    const workingOn7: Session = {
      id: 2,
      rev: 1,
      post: 1,
      member: 4,
      state: "working",
      work: 7,
      error: null,
      tokens: { input: 0, cached: 0, output: 0 },
      changed: [],
    };
    const workingOn3: Session = { ...workingOn7, work: 3 };

    expect(workOwnerLight({ id: 7, state: "doing" }, workingOn7)).toBe("work");
    expect(workOwnerLight({ id: 7, state: "doing" }, workingOn3)).toBe("rest");
    expect(workOwnerLight({ id: 1, state: "done" }, undefined)).toBe("done");
    expect(workOwnerLight({ id: 3, state: "review" }, undefined)).toBe("rest");

    const map = new Map<Id, Pick<Work, "title" | "state">>([
      [1, { title: "后端", state: "done" }],
      [3, { title: "回复方式", state: "doing" }],
      [7, { title: "重名处理", state: "doing" }],
    ]);
    const waitFmt = (titles: readonly string[]) => `等 ${titles.join("、")}`;

    expect(
      workLine({ state: "done", result: "已合并", after: [], last: { by: 1, text: "旧消息" } }, map, waitFmt, "你"),
    ).toBe("已合并");
    expect(workLine({ state: "waiting", result: null, after: [1, 3, 7], last: null }, map, waitFmt, "你")).toBe(
      "等 回复方式、重名处理",
    );
    expect(
      workLine({ state: "doing", result: null, after: [], last: { by: 4, text: "正在改" } }, map, waitFmt, "你"),
    ).toBe("正在改");

    expect(hasBranchChange(null)).toBe(false);
    // Two pieces with disjoint files -> exact file count and summed lines
    expect(
      summarizePostChanges([
        {
          dropped: false,
          branch: {
            name: "a",
            into: "m",
            files: 2,
            added: 100,
            removed: 10,
            paths: ["a.ts", "b.ts"],
            folder: null,
            merged: true,
          },
        },
        {
          dropped: false,
          branch: {
            name: "b",
            into: "m",
            files: 1,
            added: 20,
            removed: 5,
            paths: ["c.ts"],
            folder: "/tmp",
            merged: false,
          },
        },
        { dropped: false, branch: null },
      ]),
    ).toEqual({ files: 3, added: 120, removed: 15 });
    // One file in two pieces + moderator direct commit + dropped piece ignored -> unique file count, lines omitted
    expect(
      summarizePostChanges(
        [
          {
            dropped: false,
            branch: {
              name: "a",
              into: "m",
              files: 2,
              added: 100,
              removed: 10,
              paths: ["a.ts", "shared.ts"],
              folder: null,
              merged: true,
            },
          },
          {
            dropped: false,
            branch: {
              name: "b",
              into: "m",
              files: 2,
              added: 40,
              removed: 8,
              paths: ["b.ts", "shared.ts"],
              folder: "/tmp",
              merged: false,
            },
          },
          {
            dropped: true,
            branch: {
              name: "d",
              into: "m",
              files: 2,
              added: 99,
              removed: 99,
              paths: ["dropped1.ts", "dropped2.ts"],
              folder: null,
              merged: false,
            },
          },
        ],
        [{ changed: [{ path: "README.md", at: 1 }] }],
      ),
    ).toEqual({ files: 4 });
    // Single piece with truncated/legacy paths still knows its own exact count and lines
    expect(
      summarizePostChanges([
        {
          dropped: false,
          branch: { name: "a", into: "m", files: 250, added: 500, removed: 50, paths: [], folder: null, merged: true },
        },
      ]),
    ).toEqual({ files: 250, added: 500, removed: 50 });
    // Multiple pieces where one lacks full paths -> exact deduplicated count is unknown without reading git
    expect(
      summarizePostChanges([
        {
          dropped: false,
          branch: { name: "a", into: "m", files: 4, added: 168, removed: 22, paths: [], folder: null, merged: true },
        },
        {
          dropped: false,
          branch: {
            name: "b",
            into: "m",
            files: 2,
            added: 61,
            removed: 8,
            paths: ["a.ts", "b.ts"],
            folder: null,
            merged: true,
          },
        },
      ]),
    ).toEqual({});
    expect(summarizePostChanges([{ dropped: false, branch: null }])).toBeNull();

    // Post tones & fresh comment / work helpers
    expect(postTone("asking")).toBe("asking");
    expect(postTone("halted")).toBe("asking");
    expect(postTone("doing")).toBe("doing");
    expect(postTone("done")).toBe("done");
    expect(isCommentFresh({ author: 4, created_at: 200 }, 100)).toBe(true);
    expect(isCommentFresh({ author: 4, created_at: 100 }, 100)).toBe(false);
    expect(isCommentFresh({ author: null, created_at: 200 }, 100)).toBe(false);
    expect(isCommentFresh({ author: 4, created_at: 50 }, null)).toBe(true);
    expect(workHasFresh(200, 100)).toBe(true);
    expect(workHasFresh(100, 100)).toBe(false);
    expect(workHasFresh(undefined, 100)).toBe(false);
  });
});
