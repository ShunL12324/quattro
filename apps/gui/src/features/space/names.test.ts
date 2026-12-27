// @vitest-environment happy-dom
import i18n from "i18next";
import { beforeAll, expect, it, vi } from "vitest";

import { initI18n, type Locale } from "../../i18n";
import type { Standing } from "../../lib/threads";
import { Eye, type View } from "./camera";
import { arrange, type Memory } from "./layout";
import { modelOf } from "./model";
import { instantly, tick } from "./motion";
import { Names, type Say } from "./names";
import { arrange as lay, routeOf } from "./plan";
import { many, type Scene, shop } from "./scenes";
import type { Now, Things, Thread } from "./things";

// (a window laid out in a hundred sizes takes seconds, and more than the usual five on a busy computer)
vi.setConfig({ testTimeout: 20_000 });
beforeAll(async () => {
  await initI18n("en");
  await i18n.loadLanguages("zh-CN");
});

const word = () => "a word";
const say = { count: word, far: word, steps: word, state: word, held: word } as unknown as Say;

it.each([
  { w: 388, h: 636 },
  { w: 388, h: 420 },
  { w: 1100, h: 700 },
])("names every thread while all of them are in the picture of $w x $h, also while the map gives", (size) => {
  const { zones, links } = modelOf(many.read, many.project, many.forms, null);
  expect(zones.map((z) => z.name)).toContain("Main thread");
  const eye = new Eye(size);
  const shapes = zones.map(({ id }) => ({ id, w: 300, d: 240, s: 1, people: 1, folk: [], lines: () => 2 }));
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
      names["names"](threads, { n: now, say, titled: null, frame: { ...size, top: 0 }, heads: [], lot: lot.words });
    });
    const shown = [...host.querySelectorAll<HTMLElement>(".space-zone")]
      .filter((el) => el.style.visibility !== "hidden")
      .map((el) => el.querySelector("b")!.textContent.replace("…", "").trim());
    const lost = zones.filter((z) => !shown.some((s) => s && z.name.startsWith(s))).map((z) => z.name);
    expect(lost, `moved ${i}, ${j}`).toEqual([]);
  }
});

interface Size {
  w: number;
  h: number;
}
/** All threads of a scene in a panel of this size, with letters of a usual width. */
function seen({ read, project, forms }: Scene, size: Size, says: Say) {
  const { zones, links } = modelOf(read, project, forms, null);
  const names = new Names(document.createElement("div"));
  const k = (names.k = 14 / 13);
  names["width"] = (text, px) => [...text].reduce((a, c) => a + (c > "\u2e80" ? 1 : 0.53) * px * k, 0);
  const all = zones.map((zone) => {
    const route = routeOf(zone.steps, zone.goal !== null, false, undefined);
    route.met = route.goal && zone.people.some(({ at }) => at === null || !route.steps.has(at));
    const now = (id: number) => ["ask", "bad", "run", "handed"].includes(route.steps.get(id)?.is ?? "");
    const at = lay(route, (id, w) => (now(id) ? { w: Math.min(w, 132), h: 64 } : undefined), {
      ...{ ...size, ...names.room(zone, route, "", says, size, true), text: k },
    });
    const told = (w: number, most: number) => names.told(zone, route, w, most, "", says);
    const folk = names.folk(zone, route, at.plan.nodes);
    const lines = (w: number) => told(w, 4).lines;
    const shape = { id: zone.id, w: at.plan.w, d: at.plan.d, s: at.s, people: zone.front.length, folk, lines };
    return { zone, route, told, shape };
  });
  const shapes = all.map(({ shape }) => shape);
  const lay3d = (size: Size, kept: Memory) => arrange(shapes, links, kept, size, k, new Eye(size));
  return { all, lay3d };
}
const none = (): Memory => ({ at: new Map(), cols: 0, rows: 0 });
const sayIn = (locale: Locale): Say => {
  const t = i18n.getFixedT(locale, "app");
  return {
    ...say,
    held: (is) => t(is === "ask" ? "office.asks" : "space.blocked"),
    far: (done, total) => t("space.far", { done, total }),
    steps: (done, count) => t("space.steps", { done, count }),
  };
};

it.each([600, 604, 612, 620, 630, 640])(
  "a common window, %i high: each thread says what it asks and how far it is",
  (h) => {
    for (const says of [sayIn("en"), sayIn("zh-CN")]) {
      const { all, lay3d } = seen(shop, { w: 366, h }, says);
      const lot = lay3d({ w: 366, h }, none());
      expect([...lot.places.values()].every(({ row }) => row?.words)).toBe(true);
      for (const { zone, route, told } of all) {
        const text = told(lot.words.w, lot.words.lines).bits.map(([, t]) => t);
        expect(text[0].slice(0, 8)).toBe(zone.name.slice(0, 8));
        expect(text.join(" ")).toContain(says.far(route.done, route.total));
        if (zone.held?.is === "ask") expect(text.join(" ")).toContain(zone.held.says.slice(0, 28));
        else if (zone.held?.says) expect(text.join(" ")).toContain(zone.held.says.slice(0, 20));
      }
    }
  },
);

it("in a large window people stand on their steps, all of them or nobody, and they do not jump at its edge", () => {
  const steps = (size: Size, kept = none(), { lay3d } = seen(shop, size, sayIn("en"))) => {
    const places = [...lay3d(size, kept).places.values()];
    const on = places.filter((p) => p.tags && !p.row).length;
    expect([0, places.length], `${size.w}x${size.h}`).toContain(on);
    return on > 0;
  };
  // (with room to spare: letters are not equally wide everywhere)
  expect(steps({ w: 1100, h: 660 })).toBe(true);
  expect(steps({ w: 1150, h: 690 })).toBe(true);
  expect(steps({ w: 1500, h: 900 })).toBe(true);
  expect(steps({ w: 366, h: 604 })).toBe(false);
  expect(steps({ w: 480, h: 790 })).toBe(false);
  // (slowly smaller and larger again: it changes once each way, and later on the way down)
  const [kept, scene] = [none(), seen(shop, { w: 900, h: 540 }, sayIn("en"))];
  const sizes = Array.from({ length: 100 }, (_, i) => 1200 - 6 * i);
  const down = sizes.map((w) => steps({ w, h: 0.6 * w }, kept, scene));
  const up = [...sizes].reverse().map((w) => steps({ w, h: 0.6 * w }, kept, scene));
  const turns = (all: boolean[]) => all.filter((x, i) => i && x !== all[i - 1]).length;
  expect([turns(down), turns(up)], `${down.map(Number).join("")} ${up.map(Number).join("")}`).toEqual([1, 1]);
  expect(down.filter(Boolean).length).toBeGreaterThan(up.filter(Boolean).length);
});

it.each(["ask", "failed", "stopped", "waits", "bad"] as const)(
  "a thread without a goal says once that it is: %s",
  (is) => {
    const { zones } = modelOf(shop.read, shop.project, shop.forms, null);
    const names = new Names(document.createElement("div"));
    names["width"] = (text, px) => 0.53 * px * text.length;
    const says = {
      ...say,
      held: (is: string) => is,
      state: (standing: string) => (standing === "asks" ? "ask" : standing),
    };
    const standing: Standing = is === "ask" ? "asks" : is === "bad" ? "working" : is;
    const read = (reason: string, who: string) => {
      const held = { is, says: reason, who: "", at: null, since: "", more: 0 };
      const zone = { ...zones[0], steps: [], goal: null, standing, held };
      const told = names.told(zone, routeOf([], false, false, undefined), 300, 4, who, says);
      return told.bits.slice(1).map(([, text]) => text);
    };
    // (a task somebody reported is news beside the thread's own state)
    const own = is === "bad" ? ["working"] : [];
    expect(read("", "")).toEqual([...own, is]);
    expect(read("Out of room", "")).toEqual([...own, `${is}: Out of room`]);
    expect(read("", "Mei")).toEqual([is === "bad" ? "working · Mei" : "Mei", is]);
  },
);

it("a thread that says itself what it asks has no mark at the edge, from the first picture on", () => {
  const size = { w: 400, h: 600 };
  const { zones } = modelOf(shop.read, shop.project, shop.forms, null);
  const eye = new Eye(size);
  const view: View = { x: 0, z: 0, s: 0 };
  eye.look(view);
  const h = {
    id: 1,
    kind: "thread",
    live: true,
    x: 0,
    z: 0,
    k: 1,
    open: 0,
    dim: 1,
    zone: zones[0],
  } as unknown as Thread;
  // (its step that asks is far outside the picture)
  const asks = { h, x: 5000, z: 0, job: { is: "ask" } };
  const things = { threads: new Map([[1, h]]), people: new Map(), steps: () => [asks] } as unknown as Things;
  const marks = (told: boolean) => {
    const host = document.createElement("div");
    const names = new Names(host);
    // (what the names do is tested above: here only whether they say it)
    names["names"] = () => {
      if (told) names["asking"].add(h);
    };
    const now = { eye, view, goal: view, focus: null, hovered: null } as unknown as Now;
    const says = { ...say, asks: "asks you" };
    names.draw({
      n: now,
      things,
      links: [],
      say: says,
      size,
      titled: null,
      back: false,
      lot: {} as Parameters<Names["draw"]>[0]["lot"],
    });
    const all = [...host.querySelectorAll<HTMLElement>(".space-over .space-mark")];
    return all.filter((m) => m.style.visibility !== "hidden").length;
  };
  expect(marks(false)).toBe(1);
  expect(marks(true)).toBe(0);
});
