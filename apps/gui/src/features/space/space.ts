// The space: one floor without an end with the threads on it, seen by an eye that flies over it. It is drawn only while
// something moves; what is in it comes from model.ts, where it stands from layout.ts.
import { Color, DirectionalLight, HemisphereLight, Scene, WebGLRenderer } from "three";

import type { Act } from "../office/live/acts";
import { drawArrows, type Ways } from "./arrows";
import { clamp, Eye, fit, give, PASSING, RESTING, toZone, type View, within } from "./camera";
import { PALETTE, reflections } from "./glass";
import { arrange, type Lot, type Memory, type Shape } from "./layout";
import { Loop } from "./loop";
import type { Model } from "./model";
import { drifting, ease, instantly, moving, put, still, tick } from "./motion";
import { headBox, named, Names, type Say } from "./names";
import { arrange as lay, crewed, LARGEST, MARGIN, PAST, type Route, routeOf } from "./plan";
import { releasePlates, ROUTE } from "./route";
import { world } from "./shaders";
import { type Maps, type Now, type Thing, Things, type Thread } from "./things";

const CLOSEST = Math.log(4);
/** Narrower than this, the threads stand in one column. */
const SLIM = 480;
/** How far the map gives, in pixels, where it cannot be moved any further. */
const GIVE = 40;

export interface Calls {
  dark: boolean;
  /** The thread that stands for the whole project. */
  home: number;
  say: Say;
  /** A thread was chosen, or with null all of them. */
  onThread(id: number | null): void;
  onPerson(name: string, thread: number): void;
  onTask(id: number): void;
  /** What a thread asks the boss was chosen; `at`: where on the page. */
  onAsk(thread: number, at: { x: number; y: number }): void;
}
export interface Space {
  set(model: Model, known?: boolean): void;
  say(say: Say): void;
  /** Goes to a thread, or with null back to all. */
  focus(id: number | null): void;
  act(act: Act): void;
  theme(dark: boolean): void;
  /** How many pictures were drawn. */
  frames(): number;
  stop(switching?: boolean): void;
}

// A change of project replaces the panel in the same React commit. Keep just
// the drawing surface and its lighting available for the incoming room.
interface Surface {
  renderer: WebGLRenderer;
  env: ReturnType<typeof reflections>;
}
let spare: Surface | undefined;
function dispose({ renderer, env }: Surface) {
  env.dispose();
  releasePlates();
  renderer.dispose();
  renderer.forceContextLoss();
}
function takeSurface(): Surface {
  const saved = spare;
  spare = undefined;
  if (saved) {
    if (!saved.renderer.getContext().isContextLost()) return saved;
    dispose(saved);
  }
  const renderer = new WebGLRenderer({ antialias: true });
  try {
    return { renderer, env: reflections(renderer) };
  } catch (e) {
    renderer.dispose();
    renderer.forceContextLoss();
    throw e;
  }
}

/** Throws where nothing can be drawn in 3D, and then leaves nothing behind. */
export function mountSpace(host: HTMLElement, calls: Calls): Space {
  const ends: (() => void)[] = [];
  const meshes: (() => void)[] = [];
  const surface = takeSurface();
  /** Gives back all that was made, the last first. */
  const stop = (switching = false) => {
    if (!ends.length) return;
    for (const end of ends.splice(0).reverse()) end();
    host.replaceChildren();
    const release = () => meshes.forEach((end) => end());
    if (!switching || spare) {
      release();
      return dispose(surface);
    }
    spare = surface;
    // Let a synchronous replacement reuse the shader programs before the
    // outgoing meshes give up their references to them.
    setTimeout(() => {
      release();
      if (spare !== surface) return;
      spare = undefined;
      dispose(surface);
    }, 0);
  };
  try {
    return { ...build(host, calls, surface, (end, mesh) => (mesh ? meshes : ends).push(end)), stop };
  } catch (e) {
    stop();
    throw e;
  }
}

/** `later`: how to give back what was just made. */
function build(
  host: HTMLElement,
  calls: Calls,
  { renderer, env }: Surface,
  later: (end: () => void, mesh?: boolean) => void,
): Omit<Space, "stop"> {
  later(() => renderer.renderLists.dispose());
  const lines = document.createElement("canvas");
  const pen = lines.getContext("2d")!;
  renderer.domElement.className = "space-picture";
  lines.className = "space-lines";
  host.append(renderer.domElement, lines);
  const names = new Names(host);
  const scene = new Scene();
  const [sky, sun] = [new HemisphereLight("#fff", "#777"), new DirectionalLight("#fff")];
  sun.position.set(-420, 900, 260);
  const ground = world();
  later(() => ground.material.dispose(), true);
  const far = new Color();
  scene.background = far;
  scene.add(sky, sun, sun.target, ground);
  const things = new Things(scene, env.texture);
  later(() => things.dispose(), true);

  const size = { w: 0, h: 0 };
  const eye = new Eye(size);
  const probe = new Eye(size);
  const view: View = { x: 0, z: 0, s: 0 };
  const goal: View = { x: 0, z: 0, s: 0 };
  const apart = { whole: 1, alone: 0 };
  let { dark, say } = calls;
  let model: Model | null = null;
  let preview = false;
  let maps: Maps = new Map();
  /** What the words at the edges take from the map of each thread. */
  let edges = new Map<number, { top: number; low: number }>();
  /** The threads whose finished stretch was opened. */
  const unfolded = new Set<number>();
  /** The threads where somebody is glad about a finished task, or on the way from it, as they were before. */
  const held = new Map<number, Route>();
  const fresh = (): Memory => ({ at: new Map(), cols: 0, rows: 0 });
  let kept = fresh();
  let lot: Lot | undefined;
  let shape = "";
  const ways: Ways = new Map();
  /** How wide for its height the panel was when the threads got their places. */
  let aspect = 0;
  let all: View | undefined;
  /** The thread the app looks at. */
  let want: number | null = null;
  /** `follow`: the view goes where the app looks. `out`: the boss went back to all, `free`: they fly by themselves. */
  let mode: "follow" | "out" | "free" = "follow";
  let hovered: Thing | null = null;
  let frames = 0;
  let primed = false;

  const live = () => [...things.threads.values()].filter((h) => h.live);
  const focused = (): Thread | null => {
    const h = mode === "follow" && want !== null ? things.threads.get(want) : undefined;
    return h?.live ? h : null;
  };

  // ------------------------------------------------------------------------------------------------- the picture

  let dirty = false;
  /** Everything besides breathing sleepers has come to rest: only they need to be drawn. */
  let quiet = false;
  const loop = new Loop((seconds) => draw(seconds));
  later(() => loop.hide());
  function wake() {
    dirty = true;
    quiet = false;
    loop.ask();
  }
  /** `whole`: the words are there at once too. */
  function draw(seconds: number, whole = false) {
    if (!model || !loop.shown) return;
    frames++;
    if (quiet && !dirty && !whole) {
      tick(seconds);
      things.breathe();
      renderer.render(scene, eye.cam);
      if (moving() || dirty) {
        quiet = false;
        loop.ask();
      } else if (drifting()) loop.slow();
      else quiet = false;
      return;
    }
    dirty = false;
    quiet = false;
    const done = [...held.keys()].filter((id) => !things.busy(id));
    for (const id of done) held.delete(id);
    if (done.length) put3d(false);
    tick(seconds);
    const n = place();
    renderer.render(scene, eye.cam);
    pen.clearRect(0, 0, size.w, size.h);
    const zones = live();
    // The overview hides the tasks. Start compiling their shared shaders
    // while it is on screen, before the first flight into a thread.
    if (!primed) {
      const plot = zones.find((h) => h.plot.steps.size)?.plot;
      if (plot) {
        primed = true;
        if (!plot.g.visible) renderer.compile(plot.g, eye.cam, scene);
      }
    }
    const middle = () => zones.reduce((a, b) => (off(b) < off(a) ? b : a));
    const titled =
      n.focus ??
      (zones.length === 1 ? zones[0] : mode === "free" && zones.length && middle().open > 0.6 ? middle() : null);
    const back = zones.length > 1 && (mode === "free" || !!n.focus);
    const { links } = model;
    const words = () => {
      names.draw(n, things, links, say, size, titled, back, lot!.words);
      drawArrows(pen, n, things, links, names.words, ways, apart.whole, apart.alone);
    };
    if (whole) instantly(words);
    else words();
    if (moving() || dirty) loop.ask();
    else if (drifting()) {
      quiet = true;
      loop.slow();
    }
  }
  const off = (h: Thread) => Math.hypot(h.x - view.x, h.z - view.z);

  function place(): Now {
    const P = PALETTE[dark ? "dark" : "light"];
    const focus = focused();
    ease(apart, "whole", mode !== "free" && !focus ? 1 : 0, 0.12);
    ease(apart, "alone", focus ? 1 : 0, 0.12);
    // over a long way first up, then across and down again
    const way = still() ? 0 : Math.hypot(goal.x - view.x, goal.z - view.z);
    const cap = way > 60 ? Math.log((Math.min(size.w, size.h) * 1.05) / way) : CLOSEST;
    ease(view, "x", goal.x, 0.3);
    ease(view, "z", goal.z, 0.3);
    ease(view, "s", Math.max(Math.min(goal.s, cap), Math.min(goal.s, all?.s ?? goal.s) - 0.25), 0.28);
    eye.look(view);
    const u = ground.material.uniforms;
    u.e.value.copy(eye.cam.position);
    u.r.value = eye.far;
    const n: Now = {
      eye,
      view,
      goal,
      all,
      focus,
      hovered,
      P,
      R: ROUTE[dark ? "dark" : "light"],
      fog: far,
      dark,
      doing: say.doing,
    };
    things.step(n);
    return n;
  }
  /** Everything at its end, without the way there. */
  function settle() {
    instantly(() => {
      tick(1);
      for (let i = 0; i < 3; i++) place();
    });
    wake();
  }

  // -------------------------------------------------------------------------------------------------- the camera

  const room = (zone: Model["zones"][number], route: Thread["plot"]["route"]) => {
    const { zones, links } = model!;
    const because = names.why(zone.id, route, (id) => zones.find((z) => z.id === id)?.name, links, say);
    return names.room(zone, route, because, say, size.w, size.h, zones.length > 1);
  };
  /** The views that show each thread, and all of them; then goes on to the one wanted. */
  function refit() {
    const zones = live();
    if (!zones.length || !size.w) return;
    for (const h of zones) {
      const { k, x, z } = h.to;
      const { plan } = h.plot;
      const { top, low } = edges.get(h.id)!;
      // (a low panel shows from what there is to do now to the goal)
      const d = plan.low ? plan.front + plan.d / 2 : plan.d;
      const at = { x, z: z + ((d - plan.d) / 2) * k, w: plan.w * k, d: d * k };
      h.fit = fit(probe, [at], size, Math.log(LARGEST / k), [MARGIN, top, MARGIN, low]);
    }
    all = zones.length === 1 ? zones[0].fit : lot?.view;
    aim();
  }
  function aim() {
    const to = mode === "free" ? undefined : (focused()?.fit ?? all);
    if (to) Object.assign(goal, to);
    wake();
  }
  function go(id: number | null) {
    want = id;
    mode = "follow";
    aim();
  }
  function back() {
    if (mode !== "free" && !focused()) return;
    mode = "out";
    aim();
  }
  /** The nearest place the view may stay at: where everything is in sight, there is no other. */
  const near = (v: View, seen: number) => (whole() ? all! : within(v, spots(), size, seen));
  const whole = () => mode !== "free" && (!focused() || live().length === 1);
  const spots = () => live().map((h) => h.to);
  const keep = (seen: number) => {
    const { x, z } = near(goal, seen);
    Object.assign(goal, { x, z });
  };
  function zoom(by: number, x: number, y: number) {
    if (!all) return;
    const s = clamp(goal.s + by, all.s - 0.12, CLOSEST);
    if (by < 0 && s <= all.s + 0.02) return back();
    if (s === goal.s) return;
    // (the point under the pointer stays there)
    probe.look(goal);
    const a = probe.floor(x, y);
    probe.look({ ...goal, s });
    const b = probe.floor(x, y);
    if (a && b) {
      // (between two threads the nearest one comes there: there is nothing to come closer to)
      const [dx, dz] = by > 0 ? toZone(a, spots()) : [0, 0];
      const part = 1 - Math.exp(-2 * by);
      goal.x += a.x - b.x + part * dx;
      goal.z += a.z - b.z + part * dz;
    }
    goal.s = s;
    mode = "free";
    keep(PASSING);
    wake();
  }

  // --------------------------------------------------------------------------------------------- pointer and keys

  function under(x: number, y: number): Thing | null {
    const n = { eye, view } as Now;
    const inside = ([x0, y0, x1, y1]: number[], up = 0) => x > x0 && x < x1 && y > y0 - up && y < y1;
    const front = <T extends { z: number }>(list: T[]) => list.sort((a, b) => b.z - a.z)[0] as T | undefined;
    const people = [...things.people.values()].filter(
      (o) => o.live && o.at && (o.h.open > 0.5 || named(o)) && inside(headBox(o, n)),
    );
    if (people.length) return people.sort((a, b) => b.at![2] - a.at![2])[0];
    const over = [...things.steps()].filter((o) => {
      if (o.h.open < 0.5) return false;
      const { h } = o;
      const to = (i: number, y: number) =>
        eye.at(h.x + h.k * (o.x + i * 53 * o.k), h.k * y, h.z + h.k * (o.z + i * 30 * o.k));
      return inside([...to(-1, o.look.top), ...to(1, 0)]);
    });
    if (over.length) return front(over)!;
    const p = eye.floor(x, y);
    const focus = focused();
    const on = (h: Thread) => !!p && Math.abs(p.x - h.x) < h.w / 2 && Math.abs(p.z - h.z) < h.d / 2;
    return live().find((h) => h !== focus && on(h)) ?? null;
  }
  function hover(x: Thing | null) {
    if (x === hovered) return;
    hovered = x;
    wake();
  }
  function choose(x: Thing, e: MouseEvent, word: boolean) {
    if (x.kind === "thread") {
      go(x.id);
      return calls.onThread(x.id);
    }
    if (x.kind === "job" && x.id === PAST) {
      if (!unfolded.delete(x.h.id)) unfolded.add(x.h.id);
      return put3d(false);
    }
    const asks = x.kind === "job" && x.job.is === "ask";
    if (asks) {
      const r = word && (e.target as Element).closest("button")?.getBoundingClientRect();
      return calls.onAsk(x.h.id, r ? { x: r.left, y: r.bottom } : { x: e.clientX, y: e.clientY });
    }
    if (x.kind === "person") calls.onPerson(x.name, x.h.id);
    else if (x.id > 0) calls.onTask(x.id);
  }

  const over = new AbortController();
  later(() => over.abort());
  const on = <K extends keyof HTMLElementEventMap>(
    kind: K,
    f: (e: HTMLElementEventMap[K]) => void,
    options: AddEventListenerOptions = {},
  ) => host.addEventListener(kind, f, { signal: over.signal, ...options });
  const spot = (e: MouseEvent): [number, number] => {
    const r = host.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const fingers = new Map<number, [number, number]>();
  let grab: { x: number; y: number; p: ReturnType<Eye["floor"]> } | null = null;
  // (a drag may begin on a name too; the click after it is not meant)
  let moved = false;
  const take = (id: number) => {
    moved = true;
    host.setPointerCapture(id);
    host.dataset.grabbing = "";
    hover(null);
  };
  on("pointerdown", (e) => {
    if (e.button) return;
    const [x, y] = spot(e);
    if (!fingers.size) moved = false;
    fingers.set(e.pointerId, [x, y]);
    grab = { x, y, p: eye.floor(x, y) };
    if (fingers.size > 1) for (const id of fingers.keys()) take(id);
  });
  on("pointermove", (e) => {
    const [x, y] = spot(e);
    if (!fingers.has(e.pointerId)) {
      if (e.pointerType === "touch") return;
      const target = e.target as Element;
      const x1 = names.of(target) ?? (target.closest("button") ? null : under(x, y));
      host.toggleAttribute("data-hot", !!x1);
      return hover(x1);
    }
    const before = [...fingers.values()];
    fingers.set(e.pointerId, [x, y]);
    if (before.length > 1) {
      const now = [...fingers.values()];
      const wide = ([a, b]: [number, number][]) => Math.hypot(a[0] - b[0], a[1] - b[1]) || 1;
      grab = null;
      return zoom(Math.log(wide(now) / wide(before)), (now[0][0] + now[1][0]) / 2, (now[0][1] + now[1][1]) / 2);
    }
    if (!grab?.p) return;
    if (!moved) {
      if (Math.hypot(x - grab.x, y - grab.y) < 5) return;
      if (!all) return;
      take(e.pointerId);
      if (!whole()) {
        mode = "free";
        goal.s = view.s;
      }
    }
    probe.look(view);
    const p = probe.floor(x, y);
    if (!p) return;
    const [x1, z1] = [view.x + grab.p.x - p.x, view.z + grab.p.z - p.z];
    const end = near({ x: x1, z: z1, s: view.s }, PASSING);
    const scale = Math.exp(view.s);
    const [dx, dz] = give(x1 - end.x, z1 - end.z, GIVE / scale);
    Object.assign(goal, { x: end.x + dx, z: end.z + dz });
    // (the hand holds it; what is further than the hand went, over a wide gap to the next thread, it glides)
    const step = Math.hypot(x - before[0][0], y - before[0][1]);
    if (Math.hypot(goal.x - view.x, goal.z - view.z) * scale < 2 * step + 12) {
      put(view, "x", goal.x);
      put(view, "z", goal.z);
    }
    wake();
  });
  const drop = (e: PointerEvent) => {
    fingers.delete(e.pointerId);
    grab = null;
    if (fingers.size) return;
    delete host.dataset.grabbing;
    if (!moved || !all) return;
    // (let go, it glides back to where it may stay)
    keep(RESTING);
    wake();
  };
  on("pointerup", drop);
  on("pointercancel", drop);
  on("pointerleave", () => !fingers.size && hover(null));
  on(
    "click",
    (e) => {
      if (moved && e.detail) {
        moved = false;
        e.stopPropagation();
        return;
      }
      const target = e.target as Element;
      if (names.home(target)) {
        mode = "out";
        want = null;
        aim();
        return calls.onThread(null);
      }
      const word = names.leads(target) ?? names.of(target);
      const x = word ?? under(...spot(e));
      if (x) choose(x, e, !!word);
    },
    { capture: true },
  );
  on(
    "wheel",
    (e) => {
      e.preventDefault();
      zoom(-clamp(e.deltaY, -120, 120) * (e.ctrlKey ? 0.012 : 0.0024), ...spot(e));
    },
    { passive: false },
  );
  on("focusin", (e) => hover(names.of(e.target as Element)));
  on("focusout", () => hover(null));
  renderer.domElement.addEventListener("webglcontextrestored", wake, { signal: over.signal });

  // ------------------------------------------------------------------------------------------------ size and light

  /** The map of each thread for this panel; one that was there is only changed where it has to be. */
  function mapped({ zones }: Model): Maps {
    return new Map(
      zones.map((zone) => {
        const { id, steps, goal, people } = zone;
        const route = routeOf(steps, goal !== null, unfolded.has(id), held.get(id));
        route.met = route.goal && people.some(({ at }) => at === null || !route.steps.has(at));
        const edge = room(zone, route);
        edges.set(id, edge);
        const panel = { ...size, ...edge, text: names.k };
        const [needs, was] = [names.needs(id, route, say), maps.get(id)?.at];
        // (with a goal, whoever is at no step stands there)
        const loose = route.goal ? 0 : people.filter(({ at }) => at === null || !route.steps.has(at)).length;
        const at =
          zones.length === 1 && loose ? crewed(route, needs, panel, loose, was) : lay(route, needs, panel, was);
        return [id, { route, at }];
      }),
    );
  }
  function put3d(first: boolean) {
    if (!model || !loop.shown) return;
    maps = mapped(model);
    const shapes = model.zones.map((zone): Shape => {
      const { route, at } = maps.get(zone.id)!;
      const lines = (w: number) => names.told(zone, route, w, 4, "", say).lines;
      return {
        id: zone.id,
        w: at.plan.w,
        d: at.plan.d,
        s: at.s,
        people: zone.front.length,
        folk: names.folk(zone, route, at.plan.nodes),
        lines,
      };
    });
    lot = arrange(shapes, model.links, kept, size, names.k, probe);
    const { places } = lot;
    things.set(model, places, maps);
    if (hovered && (hovered.kind === "job" ? hovered.out : !hovered.live)) hovered = null;
    const is = JSON.stringify([...places]);
    if (is !== shape) {
      shape = is;
      refit();
    }
    if (first) settle();
    else wake();
  }
  function resize() {
    const [w, h] = [host.clientWidth, host.clientHeight];
    if (!w || !h || document.hidden) {
      // (`size` stays: a panel that comes back as it was keeps its arrangement)
      loop.hide();
      hovered = null;
      return;
    }
    const back = !loop.shown;
    const ratio = Math.min(2, devicePixelRatio);
    // The observer's initial notification follows the first synchronous draw.
    // Resizing the canvas to itself clears it and repeats the whole layout.
    if (!back && w === size.w && h === size.h && ratio === renderer.getPixelRatio()) return;
    loop.show();
    const turn = aspect ? w / h / aspect : 1;
    // (the list below gets a line more or less just when something moves here: that goes on)
    const same = !!size.w && w === size.w;
    const other = !size.w || size.w < SLIM !== w < SLIM || turn > 1.6 || turn < 1 / 1.6;
    if (other) aspect = w / h;
    Object.assign(size, { w, h });
    names.measure();
    renderer.setPixelRatio(ratio);
    renderer.setSize(w, h);
    lines.width = w * ratio;
    lines.height = h * ratio;
    pen.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (!model) return;
    // a panel of another shape gets its own arrangement
    if (other) {
      edges = new Map();
      kept = fresh();
      maps = new Map();
      held.clear();
    }
    shape = "";
    // (what happened while nobody saw it is not played now: everything is where it belongs)
    if (back) {
      held.clear();
      instantly(() => put3d(true));
    } else put3d(other || !same);
    // (a canvas that changes its size is empty: it is filled before anybody sees it)
    draw(0, back);
  }
  function light() {
    const P = PALETTE[dark ? "dark" : "light"];
    far.set(P.far);
    ground.material.uniforms.f.value.set(P.far);
    ground.material.uniforms.n.value.set(P.near);
    sun.intensity = P.sun;
    sky.intensity = P.sky;
    host.style.setProperty("--space-air", P.far.getStyle());
    wake();
  }
  light();
  const watch = new ResizeObserver(resize);
  later(() => watch.disconnect());
  watch.observe(host);
  const motion = new MutationObserver(wake);
  motion.observe(document.documentElement, { attributeFilter: ["data-motion"] });
  later(() => motion.disconnect());
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) loop.hide();
      else if (host.clientWidth && host.clientHeight) resize();
    },
    { signal: over.signal },
  );
  resize();

  return {
    set(next, known = true) {
      // On a cold switch the thread names and goals are already available.
      // Show them once, without guessing who is at work, until both reads finish.
      if (model === next || (!known && (model || !next.zones.length))) return;
      const first = !model?.zones.length || preview;
      if (preview) {
        // The completed office gets the same layout as a warm visit.
        kept = fresh();
        maps.clear();
        shape = "";
      }
      preview = !known;
      model = known ? next : { ...next, zones: next.zones.map((z) => ({ ...z, people: [], front: [] })) };
      if (!loop.shown) return;
      for (const zone of next.zones) {
        const map = maps.get(zone.id);
        if (map && things.glad(zone).length) held.set(zone.id, map.route);
      }
      put3d(first);
      if (first) draw(0, true);
    },
    say(next) {
      say = next;
      wake();
    },
    focus(id) {
      // (the thread of the whole project was chosen here: for the app that is all of them)
      if (id === null && want === calls.home && mode === "follow") return;
      if (id === want && mode === "follow") return;
      go(id);
    },
    act(act) {
      if (!loop.shown) return;
      for (const to of act.to) things.hand(act.who, to);
      wake();
    },
    theme(next) {
      dark = next;
      light();
    },
    frames: () => frames,
  };
}
