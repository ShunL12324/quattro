// @vitest-environment happy-dom
// How an unsized panel divides its height: by what the map needs, unless a divider was dragged.
import { beforeEach, expect, it } from "vitest";

import { type PanelView } from "../../lib/store";
import { type AdaptiveInput, computeAdaptiveShares, currentShares, DEFAULT, keep, syncShares } from "./shares";

const HEIGHT = 900;
const all = { members: true, tasks: true, project: true };
const input = (over: Partial<AdaptiveInput> = {}): AdaptiveInput => ({
  avail: HEIGHT,
  visible: all,
  mapContentHeight: 200,
  headerHeight: 100,
  detailHeight: 0,
  rosterHeight: 40,
  emptyThread: false,
  tasksNatural: 110,
  tasksExpanded: false,
  projectEmpty: false,
  ...over,
});

beforeEach(() => {
  localStorage.clear();
  document.body.replaceChildren();
});

/** happy-dom lays nothing out: the heights are given. */
function sized(el: HTMLElement, h: number) {
  for (const key of ["offsetHeight", "clientHeight", "scrollHeight"])
    Object.defineProperty(el, key, { configurable: true, value: h });
  return el;
}

/** The panel of a thread, its map inside `.fp-body` with everything that floats over it. */
function panel(map: number) {
  document.body.innerHTML = `
    <aside class="panel">
      <div class="panel-view" data-view="members">
        <div class="flat-plan" data-map-content-height="${map}">
          <header class="fp-head"></header>
          <button data-flat-completed=""></button>
          <div class="fp-body"><div data-canvas-viewport=""></div></div>
        </div>
        <section class="team-list" data-open="false"></section>
      </div>
      <div class="panel-view" data-view="tasks">
        <section class="tasks-view"><div class="view-head"></div><div class="ptab-body"></div></section>
        <section class="tasks-view is-open"><div class="view-head"></div><div class="ptab-body"></div></section>
      </div>
      <div class="panel-view" data-view="project" data-project-empty="false"></div>
    </aside>`;
  const get = (css: string) => document.querySelector<HTMLElement>(css)!;
  sized(get(".panel"), HEIGHT);
  sized(get(".fp-head"), 80);
  sized(get("[data-flat-completed]"), 32);
  sized(get(".team-list"), 40);
  // the tasks of an earlier thread stay rendered, hidden: they have no height
  sized(get(".tasks-view.is-open"), 160);
  sized(get(".is-open .view-head"), 32);
  sized(get(".is-open .ptab-body"), 70);
  const body = sized(get(".fp-body"), 0);
  const px = (v: PanelView) => {
    const grow = (x: PanelView) => Number(get(`[data-view="${x}"]`).style.flexGrow);
    return (HEIGHT * grow(v)) / (grow("members") + grow("tasks") + grow("project"));
  };
  return { root: get(".panel"), plan: get(".flat-plan"), body, px };
}

it("gives the space back to the project when a long map becomes a short one", () => {
  const { root, plan, body, px } = panel(2000);
  syncShares(root);
  const long = { members: px("members"), project: px("project") };
  expect(long.members).toBeGreaterThan(550);
  expect(px("tasks")).toBeCloseTo(32 + 70 + 8, -1);

  // the map's box still has the height the long map got: it must not count as need
  sized(body, long.members - 152);
  plan.dataset.mapContentHeight = "160";
  syncShares(root);
  expect(px("members")).toBeCloseTo(80 + 32 + 160 + 40 + 8, -1);
  expect(px("project")).toBeGreaterThan(long.project + 200);

  // and a second measure changes nothing
  sized(body, px("members") - 152);
  const before = px("members");
  syncShares(root);
  expect(px("members")).toBe(before);
});

it("gives New task, under a map without a task, its own room", () => {
  const { root, body, px } = panel(200);
  syncShares(root);
  const before = px("members");
  body.insertAdjacentHTML("beforeend", '<div class="fp-empty-action"></div>');
  sized(body.querySelector<HTMLElement>(".fp-empty-action")!, 50);
  syncShares(root);
  expect(px("members") - before).toBeCloseTo(50, -1);

  // and the height below, when the project shows nothing there
  document.querySelector<HTMLElement>('[data-view="project"]')!.dataset.projectEmpty = "true";
  syncShares(root);
  expect(px("project")).toBeLessThanOrEqual(110);
});

it("leaves dragged dividers where they are, whatever the map needs", () => {
  const { root, plan, px } = panel(2000);
  keep({ members: 30, tasks: 45, project: 25 }, root);
  plan.dataset.mapContentHeight = "160";
  syncShares(root);
  expect([px("members"), px("tasks"), px("project")]).toEqual([270, 405, 225]);

  keep(DEFAULT, root);
  expect(px("members")).toBeCloseTo(320, -1);
});

it("keeps every pane at a usable height, in low windows too", () => {
  for (const avail of [320, 480, 700, 1100])
    for (const mapContentHeight of [120, 5000])
      for (const over of [{}, { tasksNatural: 900, tasksExpanded: true }, { rosterHeight: 300 }]) {
        const s = computeAdaptiveShares(input({ avail, mapContentHeight, ...over }));
        const px = (v: PanelView) => (avail * s[v]) / (s.members + s.tasks + s.project);
        expect(px("members")).toBeGreaterThanOrEqual(Math.min(178, avail * 0.45));
        expect(px("tasks")).toBeGreaterThanOrEqual(Math.min(74, avail * 0.19));
        expect(px("project")).toBeGreaterThanOrEqual(Math.min(74, avail * 0.19));
      }
});

it("adds an open detail to what the map needs", () => {
  const closed = computeAdaptiveShares(input());
  const open = computeAdaptiveShares(input({ detailHeight: 150 }));
  expect(open.members - closed.members).toBeCloseTo((150 / HEIGHT) * 100, 0);
});

it("keeps the default split in the project overview, and an empty thread's Tasks at one line without the map", () => {
  expect(computeAdaptiveShares(input({ mapContentHeight: null }))).toEqual(DEFAULT);
  const s = computeAdaptiveShares(
    input({ mapContentHeight: null, visible: { ...all, members: false }, tasksNatural: 40 }),
  );
  expect((HEIGHT * s.tasks) / (s.tasks + s.project)).toBeCloseTo(40, -1);
});

it("shows all of an empty thread's view with the roster open in a low window", () => {
  const visible = { ...all, tasks: false };
  const over = { avail: 586, visible, mapContentHeight: 270, headerHeight: 70, rosterHeight: 160 };
  const s = computeAdaptiveShares(input({ ...over, emptyThread: true }));
  const members = (586 * s.members) / (s.members + s.project);
  expect(members).toBeCloseTo(70 + 270 + 160 + 8, -1);
  expect(586 - members).toBeGreaterThanOrEqual(75);
});

it("takes only the line of folded tasks off the height, and saves a usable share for them", () => {
  const { root, plan, px } = panel(2000);
  const tasks = document.querySelector<HTMLElement>('[data-view="tasks"]')!;
  tasks.dataset.folded = "true";
  plan.dataset.mapContentHeight = "160";
  syncShares(root);
  expect(tasks.style.flexGrow).toBe("0");
  const rest = HEIGHT - 32; // the line
  expect((px("members") * rest) / HEIGHT).toBeCloseTo(80 + 32 + 160 + 40 + 8, -1);

  // a divider dragged now starts from these sizes, and the tasks unfold to about their default
  const now = currentShares(root);
  expect(now.tasks).toBe(DEFAULT.tasks);
  expect(now.members + now.tasks + now.project).toBeCloseTo(100, 0);
});
