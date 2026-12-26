// The space: one floor without an end with the threads on it, seen by an eye that flies over it. It is drawn only while
// something moves; what is in it comes from model.ts, where it stands from layout.ts.
import { Color, DirectionalLight, HemisphereLight, Scene, WebGLRenderer } from "three";

import type { Act } from "../office/live/acts";
import { drawArrows } from "./arrows";
import { clamp, Eye, fit, LOW, type View } from "./camera";
import { PALETTE, reflections } from "./glass";
import { type Air, arrange, type Memory, type Place } from "./layout";
import type { Model } from "./model";
import { ease, instantly, moving, put, still, tick } from "./motion";
import { blockBox, headBox, Names, type Say } from "./names";
import { world } from "./shaders";
import { type Now, type Thing, Things, type Thread } from "./things";

const CLOSE = Math.log(1.55);
const CLOSEST = Math.log(2.2);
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
  let places = new Map<number, Place>();
  let kept: Memory = { at: new Map() };
  let shape = "";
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
    drawArrows(pen, n, things, model.links, apart.whole, apart.alone);
    // (a line passes behind the words)
    for (const [x0, y0, x1, y1] of names.words) pen.clearRect(x0 - 3, y0, x1 - x0 + 6, y1 - y0);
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
    const closed = size.h < LOW && mode !== "free" && !focus && live().length > 1;
    const n: Now = {
      closed,
      eye,
      view,
      goal,
      all,
      focus,
      alone: !!focus,
      hovered,
      lit: litBy(hovered),
      P,
      fog: far,
      dark,
    };
    things.step(n);
    return n;
  }
  /** What is pointed at and all it has to do with stay clear, the rest steps back. */
  function litBy(x: Thing | null): Set<Thing> | null {
    if (!x || x.kind === "thread") return null;
    const lit = new Set<Thing>([x]);
    const job = x.kind === "job" ? x : x.host;
    if (!job) return lit;
    lit.add(job);
    for (const o of things.jobs.values())
      if (o.live && (job.job.after.includes(o.id) || o.job.after.includes(job.id))) lit.add(o);
    for (const o of things.people.values()) if (o.host && lit.has(o.host)) lit.add(o);
    return lit;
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

  /** The views that show each thread, and all of them; then goes on to the one wanted. */
  function refit() {
    const zones = live();
    if (!zones.length || !size.w) return;
    for (const h of zones) h.fit = fit(probe, [h.to], size, CLOSE, false);
    all = fit(probe, [...zones.map((h) => h.to)], size, CLOSE, true);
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
  function whole() {
    if (mode !== "free" && !focused()) return;
    mode = "out";
    aim();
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
    if (by < 0 && s <= all.s + 0.02) return whole();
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
    const jobs = [...things.jobs.values()].filter(
      (o) => o.live && (o.h.open > 0.5 || o.job.asks) && inside(blockBox(o, n), o.old ? 0 : 6),
    );
    if (jobs.length) return front(jobs)!;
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
    const job = x.kind === "job" ? x : word ? x.host : undefined;
    const asks = job?.job.asks || (word && x.kind === "person" && x.one.does === "ask");
    if (asks) {
      const r = (e.target as Element).closest("button")?.getBoundingClientRect();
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
      if (names.back.contains(target)) {
        mode = "out";
        want = null;
        aim();
        return calls.onThread(null);
      }
      const word = names.of(target);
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

  /** Places for all of them: as large as they get in this panel with room for their names. */
  function settleDown(zones: Model["zones"], links: Model["links"]) {
    const [tall, wide] = size.h < LOW ? [24, 116] : [48, size.w < SLIM ? 96 : 130];
    let air: Air = { gap: 330, name: 300, deep: 2.5 };
    let best = -1;
    for (let i = 0; i < 7; i++) {
      const memory: Memory = { at: new Map(), air };
      const at = arrange(zones, links, memory, size);
      const { s, fill } = fit(probe, [...at.values()], size, CLOSE, true);
      const px = Math.exp(s);
      const [gap, name] = [tall / (px * 0.5), wide / (px * 0.9)];
      const good = px * Math.min(1, air.gap / gap) * Math.min(1, air.name / name);
      if (good > best) {
        best = good;
        kept = memory;
      }
      air = {
        gap: clamp((air.gap + gap) / 2, 160, 1100),
        name: clamp((air.name + name) / 2, 240, 900),
        deep: clamp(air.deep * (fill < 0.8 ? 1.3 : 0.9), 0.8, 9),
      };
    }
  }
  function put3d(first: boolean) {
    if (!model || !size.w) return;
    if (!kept.at.size && model.zones.length > 1) settleDown(model.zones, model.links);
    places = arrange(model.zones, model.links, kept, size);
    things.set(model, places);
    if (hovered && !hovered.live) hovered = null;
    const is = JSON.stringify([...places].map(([id, { x, z, w, d }]) => [id, x, z, w, d]));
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
    const other = !size.w || size.w < SLIM !== w < SLIM || turn > 1.6 || turn < 1 / 1.6;
    if (other) aspect = w / h;
    if ((size.h || LOW) >= LOW && h < LOW && mode === "follow") mode = "out";
    else if (size.h && size.h < LOW && h >= LOW && mode === "out") mode = "follow";
    Object.assign(size, { w, h });
    const ratio = Math.min(2, devicePixelRatio);
    renderer.setPixelRatio(ratio);
    renderer.setSize(w, h);
    lines.width = w * ratio;
    lines.height = h * ratio;
    pen.setTransform(ratio, 0, 0, ratio, 0, 0);
    if (!model) return;
    if (other) {
      // a panel of another shape gets its own arrangement
      kept = { at: new Map() };
      shape = "";
      put3d(true);
    } else {
      refit();
      settle();
    }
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
      // (a low picture stays with all of them until one is chosen in it)
      if (size.h && size.h < LOW) {
        mode = "out";
        aim();
      }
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
