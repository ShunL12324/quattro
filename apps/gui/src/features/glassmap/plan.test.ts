import { describe, expect, it } from "vitest";

import type { MapTask, TaskState } from "./contract";
import { crossings, type Line, linesOf, pointOn, toGoal } from "./lines";
import { placeOf, type Spot } from "./place";
import { type NodeId, planOf } from "./plan";

const task = (id: number, state: TaskState, after: number[] = []): MapTask => ({
  id,
  title: `Task ${id}`,
  state,
  people: [],
  steps: [],
  after,
});
const ranksOf = (tasks: MapTask[], unfolded = false) => planOf(tasks, true, unfolded).ranks.map(({ ids }) => ids);
const linksOf = (tasks: MapTask[], unfolded = false) =>
  planOf(tasks, true, unfolded).links.map(({ from, to }) => `${from}>${to}`);

/** Threads as they come: short and long, side by side and one after the other. */
const THREADS: Record<string, MapTask[]> = {
  tidy: [task(1, "done"), task(2, "running", [1]), task(3, "waiting", [1]), task(4, "later", [2, 3])],
  mixed: [
    task(42, "running"),
    task(43, "running"),
    task(44, "done"),
    task(45, "later", [42]),
    task(50, "running"),
    task(46, "running"),
    task(47, "running"),
    task(48, "waiting"),
    task(49, "stuck"),
    task(51, "later"),
    ...[40, 39, 38, 37].map((id) => task(id, "done")),
  ],
  deep: [
    ...[1, 2, 3].map((id) => task(id, "done", id > 1 ? [id - 1] : [])),
    task(4, "running", [3]),
    task(5, "running", [3]),
    task(6, "failed", [2]),
    task(7, "later", [4, 5]),
    task(8, "later", [6]),
    task(9, "later", [7, 8]),
    task(10, "later", [5]),
  ],
  // (one goes straight down beside others that divide, come together and divide again)
  divided: [
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((id) => task(id, "done", id > 3 ? [id - 3] : [])),
    task(20, "running", [7]),
    task(21, "running", [8]),
    task(22, "waiting", [9]),
    task(30, "later", [20]),
    task(31, "later", [21]),
    task(32, "later", [22]),
    task(33, "later", [30, 31]),
    task(34, "later", [32]),
    ...[40, 41, 42].map((id) => task(id, "later", [33])),
    ...[43, 44, 45, 46].map((id) => task(id, "later", [id - 3])),
  ],
  many: Array.from({ length: 25 }, (_, i) =>
    task(i + 1, i < 9 ? "done" : i < 14 ? "running" : "later", i > 2 ? [i - 2, ...(i % 4 ? [] : [i - 1])] : []),
  ),
};
/** Cards are as high as what is in them: different ones. */
const highOf = (id: NodeId) => 60 + ((Number(id) * 37) % 110);
const placed = (tasks: MapTask[], unfolded = false, free = 0) => {
  const plan = planOf(tasks, true, unfolded);
  const { spots, frame } = placeOf(plan, true, highOf, free);
  return { spots, frame, lines: linesOf(plan, spots, frame) };
};
const pointsOf = (line: Line) =>
  line.pieces.flatMap((piece) => Array.from({ length: 33 }, (_, i) => pointOn(piece, i / 32)));
const inside = (s: Spot, [x, y]: readonly [number, number]) =>
  Math.abs(x - s.x) < s.w / 2 + 2 && y > s.y + 1 && y < s.y + s.h - 1;

describe("which task stands where", () => {
  it("folds what is finished, and puts what waits for an answer first", () => {
    expect(ranksOf(THREADS.tidy)).toEqual([[3, 2], [4]]);
    expect(ranksOf(THREADS.tidy, true)).toEqual([[1], [3, 2], [4]]);
    expect(planOf(THREADS.tidy, true, false).done).toBe(1);
  });

  it("keeps a waiting task below the running one it needs", () => {
    expect(ranksOf([task(1, "running"), task(2, "waiting", [1])])).toEqual([[1], [2]]);
  });

  it("draws no line that follows from others, none upwards, and survives a circle", () => {
    expect(linksOf([task(1, "running"), task(2, "later", [1]), task(3, "later", [1, 2])])).toEqual([
      "1>2",
      "2>3",
      "3>goal",
    ]);
    expect(ranksOf([task(1, "running", [2]), task(2, "running", [1])]).flat()).toHaveLength(2);
  });

  it("leads only what nobody waits for to the goal", () => {
    expect(linksOf(THREADS.mixed).filter((l) => l.startsWith("42>"))).toEqual(["42>45"]);
  });
});

describe.each(Object.entries(THREADS))("the map of a %s thread", (_, tasks) => {
  const ways = [false, true].map((unfolded) => placed(tasks, unfolded));

  it("lays no card over another one", () => {
    for (const { spots } of ways) {
      const all = [...spots.values()];
      all.forEach((a, i) => {
        for (const b of all.slice(i + 1))
          expect(Math.abs(a.x - b.x) >= (a.w + b.w) / 2 + 20 || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
      });
    }
  });

  it("leads no line over a card", () => {
    for (const { spots, lines } of ways)
      for (const line of lines)
        for (const [id, spot] of spots)
          expect(pointsOf(line).some((p) => inside(spot, p)) ? `${line.key} over ${id}` : "").toBe("");
  });

  it("enters the goal from straight above, wherever it is, and past the cards", () => {
    for (const { lines, frame, spots } of ways)
      for (const aside of [-300, -60, 0, 60, 300]) {
        const to = frame.mouth + aside;
        const moved = lines.filter((l) => l.goal).map((l) => toGoal(l, { left: to, right: to, down: 40 }));
        for (const line of moved) {
          const { goal, pieces } = line;
          for (const [id, spot] of spots)
            expect(pointsOf(line).some((p) => inside(spot, p)) ? `${line.key} over ${id}, ${aside}` : "").toBe("");
          const [, , c, d] = pieces[pieces.length - 1];
          expect([c[0], d[0], d[1]].map(Math.round)).toEqual(
            [to, to, (goal === "last" ? frame.end : frame.join) + 40].map(Math.round),
          );
        }
      }
  });

  it("crosses no lines on the way to the goal", () => {
    const piecesOf = (lines: Line[], goal: boolean) =>
      lines.filter(({ key }) => /.>goal$/.test(key) === goal).map(({ pieces }) => pieces);
    expect(ways.map(({ lines }) => crossings(piecesOf(lines, true), piecesOf(lines, false)))).toEqual([0, 0]);
  });

  it("gives its lines more room where the panel is higher", () => {
    const [least, more] = [placed(tasks), placed(tasks, false, 1e4)];
    expect(more.frame.end).toBeGreaterThan(least.frame.end);
  });
});
