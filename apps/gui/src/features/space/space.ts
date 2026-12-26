// The space: one floor without an end with the threads on it, seen by an eye that flies over it. It is drawn only while
// something moves; what is in it comes from model.ts, where it stands from layout.ts.
import { Color, DirectionalLight, HemisphereLight, Scene, WebGLRenderer } from "three";

import type { Act } from "../office/live/acts";
import { drawArrows, type Ways } from "./arrows";
import { type Box, clamp, Eye, fit, type View } from "./camera";
import { PALETTE, reflections } from "./glass";
import { type Air, arrange, type Memory, type Shape } from "./layout";
import type { Model } from "./model";
import { ease, instantly, moving, put, still, tick } from "./motion";
import { headBox, Names, type Say } from "./names";
import { arrange as lay, MARGIN, PAST, routeOf } from "./plan";
import { ROUTE } from "./route";
import { world } from "./shaders";
import { type Maps, type Now, type Thing, Things, type Thread } from "./things";

const CLOSE = Math.log(1.55);
const CLOSEST = Math.log(4);
/** The map of a thread is laid out for this many pixels a unit at most. */
const LARGEST = 1.25;
/** Narrower than this, the threads stand in one column. */
const SLIM = 480;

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
  set(model: Model): void;
  say(say: Say): void;
  /** Goes to a thread, or with null back to all. */
  focus(id: number | null): void;
  act(act: Act): void;
  theme(dark: boolean): void;
  /** How many pictures were drawn. */
  frames(): number;
  stop(): void;
}

/** Throws where nothing can be drawn in 3D. */
export function mountSpace(host: HTMLElement, calls: Calls): Space {
  const renderer = new WebGLRenderer({ antialias: true });
  const lines = document.createElement("canvas");
  const pen = lines.getContext("2d")!;
  renderer.domElement.className = "space-picture";
  lines.className = "space-lines";
  host.append(renderer.domElement, lines);
  const names = new Names(host);
  const env = reflections(renderer);
  const scene = new Scene();
  const [sky, sun] = [new HemisphereLight("#fff", "#777"), new DirectionalLight("#fff")];
  sun.position.set(-420, 900, 260);
  const ground = world();
  const far = new Color();
  scene.background = far;
  scene.add(sky, sun, sun.target, ground);
  const things = new Things(scene, env);

  const size = { w: 0, h: 0 };
  const eye = new Eye(size);
  const probe = new Eye(size);
  const view: View = { x: 0, z: 0, s: 0 };
  const goal: View = { x: 0, z: 0, s: 0 };
  const apart = { whole: 1, alone: 0 };
  let { dark, say } = calls;
  let model: Model | null = null;
  let maps: Maps = new Map();
  /** What the words at the edges take from the map of each thread. */
  let edges = new Map<number, { top: number; low: number }>();
  /** The threads whose finished stretch was opened. */
  const unfolded = new Set<number>();
  let kept: Memory = { at: new Map() };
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

  const live = () => [...things.threads.values()].filter((h) => h.live);
  const focused = (): Thread | null => {
    const h = mode === "follow" && want !== null ? things.threads.get(want) : undefined;
    return h?.live ? h : null;
  };

  // ------------------------------------------------------------------------------------------------- the picture

  let asked = 0;
  let dirty = false;
  let last = 0;
  function wake() {
    dirty = true;
    if (!asked && size.w) asked = requestAnimationFrame(frame);
  }
  function frame(now: number) {
    asked = 0;
    // (after a rest the first step is as long as any other)
    const step = now - last > 100 ? 1000 / 60 : Math.min(50, now - last);
    last = now;
    draw(step / 1000);
  }
  function draw(seconds: number) {
    if (!model || !size.w) return;
    dirty = false;
    frames++;
    tick(seconds);
    const n = place();
    renderer.render(scene, eye.cam);
    pen.clearRect(0, 0, size.w, size.h);
    const zones = live();
    const middle = () => zones.reduce((a, b) => (off(b) < off(a) ? b : a));
    const titled =
      n.focus ?? (zones.length === 1 ? zones[0] : mode === "free" && middle().open > 0.6 ? middle() : null);
    names.draw(n, things, model.links, say, size, titled, zones.length > 1 && (mode === "free" || !!n.focus));
    drawArrows(pen, n, things, model.links, names.words, ways, apart.whole, apart.alone);
    if ((moving() || dirty) && !asked) asked = requestAnimationFrame(frame);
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

  const room = (zone: Model["zones"][number], route: Thread["plot"]["route"], open = false) =>
    names.room(zone, route, say, size.w, size.h, model!.zones.length > 1, open);
  /** The views that show each thread, and all of them; then goes on to the one wanted. */
  function refit() {
    const zones = live();
    if (!zones.length || !size.w) return;
    for (const h of zones) {
      const { k, x, z } = h.to;
      const { plan } = h.plot;
      // (a list opened by the boss covers nothing of the map either)
      const { top, low } = names.opened(h.id) ? room(h.zone, h.plot.route, true) : edges.get(h.id)!;
      // (a low panel shows from what there is to do now to the goal)
      const d = plan.low ? plan.front + plan.d / 2 : plan.d;
      const at = { x, z: z + ((d - plan.d) / 2) * k, w: plan.w * k, d: d * k };
      h.fit = fit(probe, [at], size, Math.log(LARGEST / k), [MARGIN, top, MARGIN, low]);
    }
    all = zones.length === 1 ? zones[0].fit : whole(zones.map((h) => h.to));
    aim();
  }
  /** The view of all of them, with room for the names in front of the nearest ones. */
  function whole(places: { x: number; z: number; w: number; d: number }[]) {
    const [side, low] = [Math.min(46, size.w * 0.09), size.h < 420];
    const edge: Box = [side, low ? 10 : 28, side, (low ? 40 : 76) * names.k];
    return fit(probe, places, size, CLOSE, edge);
  }
  function aim() {
    const to = mode === "free" ? undefined : (focused()?.fit ?? all);
    if (to) Object.assign(goal, to);
    wake();
  }
  function go(id: number | null) {
    want = id;
    mode = "follow";
    if (names.less()) refit();
    else aim();
  }
  function back() {
    if (mode !== "free" && !focused()) return;
    mode = "out";
    if (names.less()) refit();
    else aim();
  }
  function keep() {
    const zones = live().map((h) => h.to);
    const edge = (k: "x" | "z", r: "w" | "d", side: number) =>
      (side > 0 ? Math.max : Math.min)(...zones.map((p) => p[k] + (side * p[r]) / 2));
    goal.x = clamp(goal.x, edge("x", "w", -1), edge("x", "w", 1));
    goal.z = clamp(goal.z, edge("z", "d", -1), edge("z", "d", 1));
  }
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
      goal.x += a.x - b.x;
      goal.z += a.z - b.z;
    }
    goal.s = s;
    mode = "free";
    keep();
    wake();
  }

  // --------------------------------------------------------------------------------------------- pointer and keys

  function under(x: number, y: number): Thing | null {
    const n = { eye, view } as Now;
    const inside = ([x0, y0, x1, y1]: number[], up = 0) => x > x0 && x < x1 && y > y0 - up && y < y1;
    const front = <T extends { z: number }>(list: T[]) => list.sort((a, b) => b.z - a.z)[0] as T | undefined;
    const people = [...things.people.values()].filter((o) => o.live && o.at && o.h.open > 0.5 && inside(headBox(o, n)));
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
      take(e.pointerId);
      goal.s = view.s;
    }
    probe.look(view);
    const p = probe.floor(x, y);
    if (!p) return;
    goal.x = view.x + grab.p.x - p.x;
    goal.z = view.z + grab.p.z - p.z;
    mode = "free";
    keep();
    put(view, "x", goal.x);
    put(view, "z", goal.z);
    wake();
  });
  const drop = (e: PointerEvent) => {
    fingers.delete(e.pointerId);
    grab = null;
    if (!fingers.size) delete host.dataset.grabbing;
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
        names.less();
        mode = "out";
        want = null;
        refit();
        return calls.onThread(null);
      }
      if (names.more(target)) return refit();
      const word = names.of(target);
      const x = word ?? under(...spot(e));
      if (x) choose(x, e, !!word);
      else if (names.less()) refit();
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

  /** Places for all of them: as large as they get in this panel with room for their names. */
  function settleDown(shapes: Shape[], links: Model["links"]) {
    const [tall, wide] = size.h < 420 ? [36, 116] : [64, size.w < SLIM ? 110 : 140];
    let air: Air = { gap: 330, name: 300, deep: 2.5 };
    let best = -1;
    for (let i = 0; i < 7; i++) {
      const memory: Memory = { at: new Map(), air };
      const { s, fill } = whole([...arrange(shapes, links, memory, size).values()]);
      const px = Math.exp(s);
      const [gap, name] = [tall / (px * 0.5), wide / (px * 0.9)];
      const good = px * Math.min(1, air.gap / gap) * Math.min(1, air.name / name);
      if (good > best) {
        best = good;
        kept = memory;
      }
      air = {
        gap: clamp((air.gap + gap) / 2, 60, 1100),
        name: clamp((air.name + name) / 2, 160, 900),
        deep: clamp(air.deep * (fill < 0.8 ? 1.3 : 0.9), 0.8, 9),
      };
    }
  }
  /** The map of each thread for this panel; one that was there is only changed where it has to be. */
  function mapped({ zones }: Model): Maps {
    return new Map(
      zones.map((zone) => {
        const { id, steps, goal } = zone;
        const route = routeOf(steps, goal !== null, unfolded.has(id));
        // (one line less below is no reason to move everything)
        const [edge, was] = [room(zone, route), edges.get(id)];
        if (was && was.low > edge.low && was.low - edge.low < size.h / 5) edge.low = was.low;
        edges.set(id, edge);
        const at = lay(route, names.needs(route, say), { ...size, ...edge, text: names.k }, maps.get(id)?.at);
        return [id, { route, at }];
      }),
    );
  }
  function put3d(first: boolean) {
    if (!model || !size.w) return;
    maps = mapped(model);
    const shapes = model.zones.map(({ id, goal, steps }): Shape => {
      const { w, d } = maps.get(id)!.at.plan;
      return { id, w, d, work: steps.length > 0, loose: goal === null };
    });
    if (!kept.at.size && shapes.length > 1) settleDown(shapes, model.links);
    const places = arrange(shapes, model.links, kept, size);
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
    if (!w || !h) return;
    const turn = aspect ? w / h / aspect : 1;
    // (the list below gets a line more or less just when something moves here: that goes on)
    const same = !!size.w && w === size.w;
    const other = !size.w || size.w < SLIM !== w < SLIM || turn > 1.6 || turn < 1 / 1.6;
    if (other) aspect = w / h;
    Object.assign(size, { w, h });
    names.measure();
    const ratio = Math.min(2, devicePixelRatio);
    renderer.setPixelRatio(ratio);
    renderer.setSize(w, h);
    lines.width = w * ratio;
    lines.height = h * ratio;
    pen.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (!model) return;
    // a panel of another shape gets its own arrangement
    if (other) {
      edges = new Map();
      kept = { at: new Map() };
      maps = new Map();
    }
    shape = "";
    put3d(other || !same);
    // (a canvas that changes its size is empty: it is filled before anybody sees it)
    draw(0);
  }
  function light() {
    const P = PALETTE[dark ? "dark" : "light"];
    far.set(P.far);
    ground.material.uniforms.f.value.set(P.far);
    ground.material.uniforms.n.value.set(P.near);
    sun.intensity = P.sun;
    sky.intensity = P.sky;
    host.style.setProperty("--space-air", P.far);
    wake();
  }
  light();
  const watch = new ResizeObserver(resize);
  watch.observe(host);
  resize();

  return {
    set(next) {
      const first = !model?.zones.length;
      model = next;
      put3d(first);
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
      for (const to of act.to) things.hand(act.who, to);
      wake();
    },
    theme(next) {
      dark = next;
      light();
    },
    frames: () => frames,
    stop() {
      over.abort();
      watch.disconnect();
      cancelAnimationFrame(asked);
      things.dispose();
      ground.material.dispose();
      env.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      host.replaceChildren();
    },
  };
}
