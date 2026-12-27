// @vitest-environment happy-dom
import { beforeAll, expect, it } from "vitest";

import { initI18n } from "../../i18n";
import { Eye, type View } from "./camera";
import { arrange } from "./layout";
import { modelOf } from "./model";
import { instantly, tick } from "./motion";
import { Names, type Say } from "./names";
import { routeOf } from "./plan";
import { many } from "./scenes";
import type { Now, Thread } from "./things";

beforeAll(() => initI18n("en"));

const word = () => "a word";
const say = { count: word, far: word, steps: word, state: word, held: word } as unknown as Say;

it.each([
  { w: 388, h: 636 },
  { w: 388, h: 420 },
  { w: 1100, h: 700 },
])("names every thread while all of them are in the picture of $w x $h, also while the map gives", (size) => {
  const { zones, links } = modelOf(many.read, many.project, many.forms, null);
  expect(zones.map((z) => z.name)).toContain("Headquarters");
  const eye = new Eye(size);
  const shapes = zones.map(({ id }) => ({ id, w: 300, d: 240, s: 1, people: 1, lines: () => 2 }));
  const lot = arrange(shapes, links, { at: new Map(), cols: 0, rows: 0 }, size, 1, eye);
  const threads = zones.map((zone) => {
    const place = lot.places.get(zone.id)!;
    const at = { flat: place.row ? 1 : 0, rx: place.row?.x, rz: place.row?.z };
    const route = routeOf(zone.steps, zone.goal !== null, false, undefined);
    return {
      ...place,
      ...at,
      to: place,
      id: zone.id,
      kind: "thread",
      dim: 1,
      zone,
      plot: { route },
    } as unknown as Thread;
  });
  const give = 40 / Math.exp(lot.view.s);
  for (const [i, j] of [
    [0, 0],
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]) {
    const view: View = { ...lot.view, x: lot.view.x + i * give, z: lot.view.z + j * give };
    eye.look(view);
    const host = document.createElement("div");
    const names = new Names(host);
    const now = { eye, view, goal: view, all: lot.view, focus: null, hovered: null } as unknown as Now;
    instantly(() => {
      tick(1);
      names["names"](threads, now, say, null, { ...size, top: 0 }, [], lot.words);
    });
    const shown = [...host.querySelectorAll<HTMLElement>(".space-zone")]
      .filter((el) => el.style.visibility !== "hidden")
      .map((el) => el.querySelector("b")!.textContent!.replace("…", "").trim());
    const lost = zones.filter((z) => !shown.some((s) => s && z.name.startsWith(s))).map((z) => z.name);
    expect(lost, `moved ${i}, ${j}`).toEqual([]);
  }
});
