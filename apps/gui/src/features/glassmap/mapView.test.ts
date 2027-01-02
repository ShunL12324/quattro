// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MapTask, TaskState } from "./contract";
import { modelOf } from "./glass/scene";
import { Lens } from "./lens";
import { linesOf } from "./lines";
import { MapView, type Picture } from "./mapView";
import { placeOf } from "./place";
import { planOf } from "./plan";
import { FLAT, Hover, matrixOf } from "./pose";
import { bottomOf, clearOf, goalAt, isWhole, type Room } from "./sight";

const task = (id: number, state: TaskState, after: number[] = []): MapTask => ({
  id,
  title: `Task ${id}`,
  state,
  people: [],
  steps: [],
  after,
});
const goal = { title: "All of it", done: 1, total: 9 };
const size = { width: 600, height: 900 };
const wide = [task(1, "done"), ...[2, 3, 4, 5, 6, 7].map((id) => task(id, "running")), task(8, "later", [7])];

function pictureOf(tasks: MapTask[]): Picture {
  const plan = planOf(tasks, true, false);
  const held = 140;
  const { spots, frame } = placeOf(plan, true, () => 120, size.height - held);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const those = (state: TaskState) => tasks.filter((t) => t.state === state).map((t) => t.id);
  const sizes = new Map(tasks.map((t) => [t.id, { h: 120, rows: [] }]));
  return {
    spots,
    room: { ...size, map: frame, goal: { w: 380, h: 90 }, held },
    lens: new Lens(size.width, size.height),
    model: modelOf({ lines: linesOf(plan, spots, frame), spots, sizes, tasks: byId }),
    goal,
    waiting: those("waiting"),
    failed: those("failed"),
    running: those("running"),
    moving: false,
    drawn: false,
  };
}

let frames: FrameRequestCallback[] = [];
let now = 0;
let thread = 0;
beforeEach(() => {
  now = performance.now();
  vi.stubGlobal("requestAnimationFrame", (act: FrameRequestCallback) => frames.push(act));
  vi.stubGlobal("cancelAnimationFrame", () => (frames = []));
});
afterEach(() => vi.unstubAllGlobals());
/** Lets the map move until it rests. Returns how many pictures that took. */
function settle(): number {
  let count = 0;
  for (; frames.length && count < 2000; count++) {
    const [all, at] = [frames, (now += 16)];
    frames = [];
    all.forEach((act) => act(at));
  }
  return count;
}
function open(tasks: MapTask[]) {
  const el = document.createElement("section");
  const show = vi.fn(() => true);
  const view = new MapView(++thread);
  view.attach(el);
  view.drawWith(show, false, true);
  const picture = pictureOf(tasks);
  view.set(picture);
  settle();
  return { view, picture, show };
}
const onPanel = ({ pan }: MapView, { spots }: Picture, id: number) => {
  const s = spots.get(id)!;
  return [s.x * pan.zoom - pan.at.x, s.y * pan.zoom - pan.at.y];
};

describe("looking at the map", () => {
  it("first shows what waits for an answer, whole", () => {
    const { view, picture } = open([...wide, task(9, "waiting", [8])]);
    expect(isWhole(picture.spots.get(9)!, picture.room, view.pan.at)).toBe(true);
  });

  it("zooms towards the pointer, and rests after that", () => {
    const { view, picture } = open(wide);
    const eye = { x: 200, y: 300 };
    const under = () => [(view.pan.at.x + eye.x) / view.pan.zoom, (view.pan.at.y + eye.y) / view.pan.zoom];
    const before = under();
    view.zoomBy(1.3, eye);
    expect(settle()).toBeLessThan(120);
    expect(view.pan.zoom).toBeCloseTo(1.3, 2);
    expect(Math.abs(under()[0] - before[0])).toBeLessThan(2);
    view.zoomBy(0.01, eye);
    settle();
    expect(view.pan.zoom * picture.room.map.width).toBeLessThanOrEqual(size.width + 1);
    view.home();
    settle();
    expect(view.pan.zoom).toBe(1);
  });

  it("gives a little beyond its end, and comes back", () => {
    const { view } = open(wide);
    const before = { ...view.pan.at };
    view.pan.press(0, 0, 0);
    view.pan.drag(0, 400, 20);
    expect(view.pan.at.y).toBeLessThan(before.y - 20);
    view.pan.drag(0, 400, 500);
    view.pan.letGo(600);
    view.wake();
    settle();
    expect(view.pan.at.y).toBeCloseTo(before.y, 0);
  });

  it("follows what waits until somebody has moved the map", () => {
    const more = [...wide, task(20, "waiting", [8])];
    const { view } = open(wide);
    const next = pictureOf(more);
    view.mouse(true);
    view.set(next);
    settle();
    expect(isWhole(next.spots.get(20)!, next.room, view.pan.at)).toBe(false);
    view.mouse(false);
    settle();
    expect(isWhole(next.spots.get(20)!, next.room, view.pan.at)).toBe(true);
  });

  it("keeps the card in the middle where it is once somebody has moved it", () => {
    const { view, picture } = open(wide);
    view.glideTo(4);
    settle();
    const before = onPanel(view, picture, 4);
    const next = pictureOf([...wide, task(20, "waiting"), task(21, "failed")]);
    view.set(next);
    settle();
    const after = onPanel(view, next, 4);
    expect(after[0]).toBeCloseTo(before[0], 0);
    expect(view.farAway()).toMatchObject({ asks: true, count: 1 });
  });

  it("tells of what is out of sight where no card is", () => {
    const { picture } = open(wide);
    const room: Room = picture.room;
    const at = { x: 0, y: 0 };
    const far = { count: 1, nearest: 7, side: "right", along: 250 } as const;
    const y = clearOf(far, picture.spots, room, at);
    for (const s of picture.spots.values())
      if (s.x + s.w / 2 > size.width - 150 && s.x - s.w / 2 < size.width)
        expect(y + 13 <= s.y || y - 13 >= s.y + s.h).toBe(true);
    expect(goalAt(room).y).toBe(bottomOf(room));
  });
});

describe("a card under the pointer", () => {
  const spot = { x: 300, y: 200, w: 210, h: 120, seen: 1 };
  const lens = new Lens(size.width, size.height);

  it("rises and turns, and lies flat again after a moment", () => {
    const hover = new Hover();
    hover.point("3", 1, 0);
    for (let i = 0; i < 30; i++) hover.step(16);
    expect(hover.moves).toBe(false);
    expect(hover.poseOf("3").lift).toBe(1);
    hover.leave();
    let steps = 0;
    for (; hover.moves; steps++) hover.step(16);
    expect(steps * 16).toBeLessThan(400);
    expect(hover.poseOf("3")).toBe(FLAT);
  });

  it("only gets a brighter edge with reduced motion", () => {
    const hover = new Hover();
    hover.plain = true;
    hover.point("3", 1, 1);
    hover.step(16);
    expect(hover.poseOf("3")).toEqual({ ...FLAT, lit: 1 });
    expect(hover.moves).toBe(false);
  });

  it("moves its words with the glass: not at all at rest, and only a little under the pointer", () => {
    const numbers = (pose: typeof FLAT) => matrixOf(spot, lens, 1, pose).slice(7, -1).split(",").map(Number);
    numbers(FLAT).forEach((n, i) => expect(n).toBeCloseTo([1, 0, 0, 1, 0, 0][i], 3));
    const [a, b, c, d] = numbers({ lift: 1, x: 0.06, y: 0.06, lit: 1 });
    for (const n of [a, d]) expect(Math.abs(n - 1)).toBeLessThan(0.03);
    for (const n of [b, c]) expect(Math.abs(n)).toBeLessThan(0.04);
  });
});
