import { describe, expect, it } from "vitest";

import { MIN_WHOLE_SCALE } from "./canvas-viewport-math";
import type { Job } from "../work/model";
import { taskGraph, type TreeId } from "./task-graph";
import { layTree, TREE, type TreeLayout, type TreeSizes } from "./tree-layout";

const STATE: Record<string, Job["state"]> = { d: "done", r: "run", a: "ask", b: "bad", w: "" };

/** One task a word: its number, its state, and what it waits for. */
function plan(text: string): Job[] {
  return text
    .trim()
    .split(/\s+/)
    .map((word) => {
      const [, id, state, after] = /^(\d+)([drabw])(.*)$/.exec(word)!;
      const waits = after ? after.split(",").map(Number) : [];
      return { id: Number(id), title: `Task ${id}`, who: "Lin", state: STATE[state], says: "", after: waits };
    });
}

const PLANS: Record<string, Job[]> = {
  one: plan("1r"),
  small: plan("1d 2r1 3r1 4w2,3"),
  busy: plan("1d 2d1 3d 4r2 5r3 6a 7b3 8w4,5 9w6 10w7,8,9"),
  many: plan("1d 2d 3d 4d 5r 6a 7r3 8w6 9w5 10w7 11w10 12w"),
  long: plan(
    "1d 2d 3d 4d 5d1,2,3,4 6d5 7r6 8r6 9w7 10w8 11w9,10 12w10 13w11,12 14w13 15w13 16w14,15 17w16 18w17 19w18",
  ),
  web: plan(`1d 2d 3d 4d 5d 6r2 7r3 8a4 9r5 10r 11w 12w 13w 14w7 15w8,10 16w9,14 17w6,14 18w13,7 19w12,16 20w11,6 21w15
    22w5,14 23w17,18 24w20,21 25w23,24 26w19,15`),
  huge: plan(`1d 2d 3d1 4d1 5d 6d5 7d 8d7 9d 10d 11d10 12d 13d12 14d2 15r3,4,14 16r6,13 17a8 18r11,13 19b9 20r13 21w15
    22w15 23w15 24w16 25w16 26w15,17 27w26,16 28w17 29w8 30w29,28 31w20 32w20 33w31,25 34w19 35w19,31 36w18,23 37w18
    38w27 39w30 40w27,24 41w27 42w21,36 43w22,41 44w38,39 45w33,35 46w40,43 47w37,42 48w34,45 49w46 50w44,46 51w47,50
    52w48,49,51,32`),
  wide: plan(Array.from({ length: 15 }, (_, i) => `${i + 1}r`).join(" ")),
  apart: plan("1d 2r1 3w2 10r 11w10 20w 21b 22w21,20 30d 31d30"),
  sixty: plan(
    Array.from(
      { length: 60 },
      (_, i) => `${i + 1}${i < 6 ? "r" : "w"}${i > 5 ? [i - 5, (i * 7) % i || 1].join(",") : ""}`,
    ).join(" "),
  ),
  sixtyWide: plan(Array.from({ length: 60 }, (_, i) => `${i + 1}${i % 4 ? "w" : "r"}${i % 4 ? i : ""}`).join(" ")),
  sixtyFan: plan(Array.from({ length: 60 }, (_, i) => `${i + 1}w${i > 40 ? `${i - 40},${i - 20}` : ""}`).join(" ")),
};

const VIEWS = [389, 590, 1100];

function lay(jobs: Job[], viewport = VIEWS[0]) {
  const graph = taskGraph(jobs);
  const sizes: TreeSizes = {
    node: (id) => {
      const state = graph.get(id)!.job?.state;
      const live = state === "run" || state === "ask" || state === "bad";
      return live
        ? { height: state === "ask" ? 128 : 74, head: 36 }
        : { height: 34 + (Number(id) % 3) * 14 || 28, head: 0 };
    },
    goal: () => ({ height: 78, head: 0 }),
  };
  return { graph, tree: layTree(graph, sizes, viewport) };
}

interface Piece {
  from: TreeId;
  to: TreeId;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The straight pieces of every line; its round corners belong to the piece they lead into. */
function piecesOf(tree: TreeLayout): Piece[] {
  return tree.lines.flatMap(({ from, to, path }) => {
    const out: Piece[] = [];
    let at = { x: 0, y: 0 };
    const go = (x: number, y: number) => {
      const [x0, x1] = [at.x, x].sort((a, b) => a - b);
      const [y0, y1] = [at.y, y].sort((a, b) => a - b);
      out.push({ from, to, x0, y0, x1, y1 });
      at = { x, y };
    };
    for (const [, kind, rest] of path.matchAll(/([MVHQ])([^MVHQ]+)/g)) {
      const n = rest.trim().split(/[ ,]+/).map(Number);
      if (kind === "M") at = { x: n[0], y: n[1] };
      else if (kind === "V") go(at.x, n[0]);
      else if (kind === "H") go(n[0], at.y);
      else {
        go(n[0], n[1]);
        go(n[2], n[3]);
      }
    }
    return out;
  });
}

function check(tree: TreeLayout, name: string) {
  const boxes = [...tree.boxes];
  for (const [i, [a, p]] of boxes.entries()) {
    expect(
      p.x >= 0 && p.y >= 0 && p.x + p.width <= tree.width && p.y + p.height <= tree.height,
      `${name}: ${a} is out`,
    ).toBe(true);
    for (const [b, q] of boxes.slice(i + 1)) {
      const apart = p.x + p.width < q.x || q.x + q.width < p.x || p.y + p.height < q.y || q.y + q.height < p.y;
      expect(apart, `${name}: ${a} on ${b}`).toBe(true);
    }
  }
  const pieces = piecesOf(tree);
  for (const piece of pieces) {
    for (const [id, box] of boxes) {
      if (id === piece.from || id === piece.to) continue;
      const free =
        piece.x1 <= box.x || piece.x0 >= box.x + box.width || piece.y1 <= box.y || piece.y0 >= box.y + box.height;
      expect(free, `${name}: the line ${piece.from}-${piece.to} goes through ${id}`).toBe(true);
    }
    for (const other of pieces) {
      // (lines to the same task run into one)
      if (other.to === piece.to) continue;
      const free = piece.x1 < other.x0 || piece.x0 > other.x1 || piece.y1 < other.y0 || piece.y0 > other.y1;
      // (a line ends on the task the next one leaves)
      if (other.from === piece.to || piece.from === other.to) continue;
      expect(free, `${name}: ${piece.from}-${piece.to} crosses ${other.from}-${other.to}`).toBe(true);
    }
  }
}

describe("layTree", () => {
  it.each(Object.entries(PLANS))("draws %s with no crossing, no line through a task, and no overlap", (name, jobs) => {
    for (const view of VIEWS) {
      const { graph, tree } = lay(jobs, view);
      expect(tree.boxes.size).toBe(graph.size);
      expect(tree.lines).toHaveLength(graph.size - 1);
      check(tree, `${name} ${view}`);
    }
  });

  it("keeps the shape of a thread that is wider than the view: the goal fits into it", () => {
    for (const view of VIEWS) {
      const { tree } = lay(PLANS.huge, view);
      const goal = tree.boxes.get("goal")!;
      const fits = view / tree.width >= MIN_WHOLE_SCALE;
      expect(goal.width).toBeLessThanOrEqual(fits ? tree.width : view - 2 * TREE.goal.beside);
      expect(goal.y + goal.height + TREE.bottom).toBe(tree.height);
    }
  });

  it("is no wider than can be read in the view, down to the narrowest panel", () => {
    for (const view of [252, 340, 600])
      for (const name of ["one", "small", "busy", "many", "long", "wide", "apart"])
        expect(view / lay(PLANS[name], view).tree.width, `${name} ${view}`).toBeGreaterThanOrEqual(MIN_WHOLE_SCALE);
  });

  it("puts one task right above the goal, and draws only the goal for none", () => {
    const one = lay(PLANS.one).tree;
    const [task, goal] = [one.boxes.get(1)!, one.boxes.get("goal")!];
    expect(task.x + task.width / 2).toBe(goal.x + goal.width / 2);
    expect([...lay([]).tree.boxes.keys()]).toEqual(["goal"]);
  });

  it.each(["sixty", "sixtyWide", "sixtyFan"])("lays out a plan of 60 tasks (%s) in under 50 ms", (name) => {
    let least = Infinity;
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      lay(PLANS[name]);
      least = Math.min(least, performance.now() - start);
    }
    expect(least).toBeLessThan(50);
  });
});
