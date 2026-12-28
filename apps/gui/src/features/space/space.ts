// The space: one floor without an end with the threads on it, seen by an eye that flies over it. It is drawn only while
// something moves; what is in it comes from model.ts, where it stands from layout.ts.
import type { Color, DirectionalLight, HemisphereLight, Scene, WebGLRenderer } from "three";

import type { Act } from "../office/live/acts";
import { drawArrows, type DrawArrowsArgs, type Ways } from "./arrows";
import { clamp, Eye, PASSING, toZone, type View, within } from "./camera";
import type { Pace } from "./figures";
import { PALETTE } from "./glass";
import { arrange, type Lot, type Memory, type Shape } from "./layout";
import { Loop } from "./loop";
import type { Model } from "./model";
import { ease, figurePace, instantly, moving, still, tick } from "./motion";
import { Names, type NamesDrawArgs, type Say } from "./names";
import { arrange as lay, crewed, type Route, routeOf } from "./plan";
import { ROUTE } from "./route";
import { bindSpaceInput, type InputCalls } from "./space-input";
import { createScene, fitZone, releaseStage, type Stage, Surface as Backing, takeStage } from "./surface";
import { type Maps, type Now, type Thing, Things, type Thread } from "./things";

const CLOSEST = Math.log(4);
/** Narrower than this, the threads stand in one column. */
const SLIM = 480;

export interface Calls extends InputCalls {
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

const fresh = (): Memory => ({ at: new Map(), cols: 0, rows: 0 });

class SpaceRuntime {
  private renderer: WebGLRenderer;
  private lines: HTMLCanvasElement;
  private pen: CanvasRenderingContext2D;
  private backing: Backing;
  private names: Names;
  private scene: Scene;
  private sky: HemisphereLight;
  private sun: DirectionalLight;
  private ground: ReturnType<typeof createScene>["ground"];
  private far: Color;
  private things: Things;
  private size = { w: 0, h: 0 };
  private eye = new Eye(this.size);
  private probe = new Eye(this.size);
  private view: View = { x: 0, z: 0, s: 0 };
  private goal: View = { x: 0, z: 0, s: 0 };
  private apart = { whole: 1, alone: 0 };
  private dark: boolean;
  private sayNow: Say;
  private model: Model | null = null;
  private preview = false;
  private maps: Maps = new Map();
  /** What the words at the edges take from the map of each thread. */
  private edges = new Map<number, { top: number; low: number }>();
  /** The threads whose finished stretch was opened. */
  private unfolded = new Set<number>();
  /** The threads where somebody is glad about a finished task, or on the way from it, as they were before. */
  private held = new Map<number, Route>();
  private kept = fresh();
  private lot: Lot | undefined;
  private shape = "";
  private ways: Ways = new Map();
  /** How wide for its height the panel was when the threads got their places. */
  private aspect = 0;
  private all: View | undefined;
  /** The thread the app looks at. */
  private want: number | null = null;
  /** `follow`: the view goes where the app looks. `out`: the boss went back to all, `free`: they fly by themselves. */
  private mode: "follow" | "out" | "free" = "follow";
  private hovered: Thing | null = null;
  private frameCount = 0;
  private primed = false;
  private dirty = false;
  /** Everything besides in-place figure loops has come to rest: only figures need to be drawn. */
  private quiet = false;
  private loop: Loop;
  /** Reused per-frame argument bags to avoid per-frame allocations in the draw loop. */
  private namesArgs: NamesDrawArgs;
  private arrowArgs: DrawArrowsArgs;

  constructor(
    private host: HTMLElement,
    private calls: Calls,
    { renderer, env }: Stage,
    later: (end: () => void, mesh?: boolean) => void,
  ) {
    this.renderer = renderer;
    this.dark = calls.dark;
    this.sayNow = calls.say;
    later(() => renderer.renderLists.dispose());
    this.lines = document.createElement("canvas");
    this.pen = this.lines.getContext("2d")!;
    this.backing = new Backing(renderer, this.lines, this.pen);
    later(() => this.backing.cancel());
    renderer.domElement.className = "space-picture";
    this.lines.className = "space-lines";
    host.append(renderer.domElement, this.lines);
    this.names = new Names(host);
    const { scene, sky, sun, ground, far } = createScene();
    this.scene = scene;
    this.sky = sky;
    this.sun = sun;
    this.ground = ground;
    this.far = far;
    later(() => this.ground.material.dispose(), true);
    this.things = new Things(this.scene, env.texture);
    later(() => this.things.dispose(), true);
    this.loop = new Loop((seconds) => this.draw(seconds));
    later(() => this.loop.hide());

    this.namesArgs = {
      n: undefined as unknown as Now,
      things: this.things,
      links: [],
      say: this.sayNow,
      size: this.size,
      titled: null,
      back: false,
      lot: undefined as unknown as Lot["words"],
    };
    this.arrowArgs = {
      pen: this.pen,
      n: undefined as unknown as Now,
      things: this.things,
      links: [],
      words: this.names.words,
      ways: this.ways,
      whole: 1,
      alone: 0,
    };

    this.bindObservers(later);
    this.light();
    this.resize();
  }

  private bindObservers(later: (end: () => void, mesh?: boolean) => void) {
    const over = new AbortController();
    later(() => over.abort());
    bindSpaceInput({
      host: this.host,
      renderer: this.renderer,
      signal: over.signal,
      calls: this.calls,
      names: this.names,
      things: this.things,
      eye: this.eye,
      probe: this.probe,
      view: this.view,
      goal: this.goal,
      unfolded: this.unfolded,
      focused: () => this.focused(),
      live: () => this.live(),
      whole: () => this.whole(),
      hasAll: () => !!this.all,
      near: (v, seen) => this.near(v, seen),
      keep: (seen) => this.keep(seen),
      zoom: (by, x, y) => this.zoom(by, x, y),
      hover: (x) => this.hover(x),
      go: (id) => this.go(id),
      setFree: () => {
        this.mode = "free";
        this.goal.s = this.view.s;
      },
      goOut: () => {
        this.mode = "out";
        this.want = null;
        this.aim();
      },
      put3d: (first) => this.put3d(first),
      wake: () => this.wake(),
    });
    const watch = new ResizeObserver((entries) => {
      const box = entries?.[entries.length - 1]?.contentRect;
      this.resize(box ? Math.round(box.width) : undefined, box ? Math.round(box.height) : undefined);
    });
    later(() => watch.disconnect());
    watch.observe(this.host);
    const motion = new MutationObserver(() => this.wake());
    motion.observe(document.documentElement, { attributeFilter: ["data-motion"] });
    later(() => motion.disconnect());
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.hidden) {
          this.backing.cancel();
          this.loop.hide();
        } else if (this.host.clientWidth && this.host.clientHeight) this.resize();
      },
      { signal: over.signal },
    );
  }

  private live = () => [...this.things.threads.values()].filter((h) => h.live);
  private focused = (): Thread | null => {
    const h = this.mode === "follow" && this.want !== null ? this.things.threads.get(this.want) : undefined;
    return h?.live ? h : null;
  };
  private off = (h: Thread) => Math.hypot(h.x - this.view.x, h.z - this.view.z);
  private whole = () => this.mode !== "free" && (!this.focused() || this.live().length === 1);
  private spots = () => this.live().map((h) => h.to);
  private near = (v: View, seen: number) => (this.whole() ? this.all! : within(v, this.spots(), this.size, seen));

  private wake() {
    this.dirty = true;
    this.quiet = false;
    this.loop.ask();
  }
  private hover(x: Thing | null) {
    if (x === this.hovered) return;
    this.hovered = x;
    this.wake();
  }

  private schedule(p: Pace) {
    if (p === "fast") this.loop.ask();
    else if (p === "work") this.loop.work();
    else if (p === "slow") this.loop.slow();
    else this.quiet = false;
  }

  private drawQuiet(seconds: number) {
    tick(seconds);
    this.things.animate();
    this.renderer.render(this.scene, this.eye.cam);
    if (moving() || this.dirty || this.held.size) {
      this.quiet = false;
      this.loop.ask();
    } else this.schedule(figurePace());
  }

  private primeShaders(zones: Thread[]) {
    if (this.primed) return;
    // The overview hides the tasks. Start compiling their shared shaders
    // while it is on screen, before the first flight into a thread.
    const plot = zones.find((h) => h.plot.steps.size)?.plot;
    if (!plot) return;
    this.primed = true;
    if (!plot.g.visible) this.renderer.compile(plot.g, this.eye.cam, this.scene);
  }

  private titledZone(n: Now, zones: Thread[]): Thread | null {
    if (n.focus) return n.focus;
    if (zones.length === 1) return zones[0];
    if (this.mode !== "free" || !zones.length) return null;
    const middle = zones.reduce((a, b) => (this.off(b) < this.off(a) ? b : a));
    return middle.open > 0.6 ? middle : null;
  }

  /** `whole`: the words are there at once too. */
  private draw(seconds: number, whole = false) {
    if (!this.model || !this.loop.shown) return;
    this.frameCount++;
    if (this.quiet && !this.dirty && !whole) return this.drawQuiet(seconds);
    this.dirty = false;
    this.quiet = false;
    const done = [...this.held.keys()].filter((id) => !this.things.busy(id));
    for (const id of done) this.held.delete(id);
    if (done.length) this.put3d(false);
    tick(seconds);
    const n = this.place();
    this.renderer.render(this.scene, this.eye.cam);
    this.pen.clearRect(0, 0, this.size.w, this.size.h);
    const zones = this.live();
    this.primeShaders(zones);
    const titled = this.titledZone(n, zones);
    const back = zones.length > 1 && (this.mode === "free" || !!n.focus);
    const { links } = this.model;
    const words = () => {
      this.namesArgs.n = n;
      this.namesArgs.links = links;
      this.namesArgs.say = this.sayNow;
      this.namesArgs.titled = titled;
      this.namesArgs.back = back;
      this.namesArgs.lot = this.lot!.words;
      this.names.draw(this.namesArgs);
      this.arrowArgs.n = n;
      this.arrowArgs.links = links;
      this.arrowArgs.words = this.names.words;
      this.arrowArgs.whole = this.apart.whole;
      this.arrowArgs.alone = this.apart.alone;
      drawArrows(this.arrowArgs);
    };
    if (whole) instantly(words);
    else words();
    if (moving() || this.dirty || this.held.size) this.loop.ask();
    else {
      const p = figurePace();
      if (p) {
        this.quiet = true;
        this.schedule(p);
      }
    }
  }

  private place(): Now {
    const P = PALETTE[this.dark ? "dark" : "light"];
    const focus = this.focused();
    ease(this.apart, "whole", this.mode !== "free" && !focus ? 1 : 0, 0.12);
    ease(this.apart, "alone", focus ? 1 : 0, 0.12);
    // over a long way first up, then across and down again
    const way = still() ? 0 : Math.hypot(this.goal.x - this.view.x, this.goal.z - this.view.z);
    const cap = way > 60 ? Math.log((Math.min(this.size.w, this.size.h) * 1.05) / way) : CLOSEST;
    ease(this.view, "x", this.goal.x, 0.3);
    ease(this.view, "z", this.goal.z, 0.3);
    ease(
      this.view,
      "s",
      Math.max(Math.min(this.goal.s, cap), Math.min(this.goal.s, this.all?.s ?? this.goal.s) - 0.25),
      0.28,
    );
    this.eye.look(this.view);
    const u = this.ground.material.uniforms;
    u.e.value.copy(this.eye.cam.position);
    u.r.value = this.eye.far;
    const n: Now = {
      eye: this.eye,
      view: this.view,
      goal: this.goal,
      all: this.all,
      focus,
      hovered: this.hovered,
      P,
      R: ROUTE[this.dark ? "dark" : "light"],
      fog: this.far,
      dark: this.dark,
      doing: this.sayNow.doing,
    };
    this.things.step(n);
    return n;
  }

  /** Everything at its end, without the way there. */
  private settle() {
    instantly(() => {
      tick(1);
      for (let i = 0; i < 3; i++) this.place();
    });
    this.wake();
  }

  private room(zone: Model["zones"][number], route: Thread["plot"]["route"]) {
    const { zones, links } = this.model!;
    const because = this.names.why(zone.id, route, (id) => zones.find((z) => z.id === id)?.name, links, this.sayNow);
    return this.names.room(zone, route, because, this.sayNow, this.size, zones.length > 1);
  }

  /** The views that show each thread, and all of them; then goes on to the one wanted. */
  private refit() {
    const zones = this.live();
    if (!zones.length || !this.size.w) return;
    for (const h of zones) fitZone(this.probe, h, this.edges.get(h.id), this.size);
    this.all = zones.length === 1 ? zones[0].fit : this.lot?.view;
    this.aim();
  }

  private refitFast() {
    const zones = this.live();
    if (!zones.length || !this.size.w) return;
    const target = this.focused() ?? (zones.length === 1 ? zones[0] : null);
    if (target) {
      fitZone(this.probe, target, this.edges.get(target.id), this.size);
      if (zones.length === 1) this.all = target.fit;
    }
    const to = this.mode === "free" ? undefined : (this.focused()?.fit ?? this.all);
    if (to) {
      Object.assign(this.goal, to);
      Object.assign(this.view, to);
    }
  }

  private aim() {
    const to = this.mode === "free" ? undefined : (this.focused()?.fit ?? this.all);
    if (to) Object.assign(this.goal, to);
    this.wake();
  }
  private go(id: number | null) {
    this.want = id;
    this.mode = "follow";
    this.aim();
  }
  private back() {
    if (this.mode !== "free" && !this.focused()) return;
    this.mode = "out";
    this.aim();
  }
  private keep(seen: number) {
    const { x, z } = this.near(this.goal, seen);
    Object.assign(this.goal, { x, z });
  }
  private zoom(by: number, x: number, y: number) {
    if (!this.all) return;
    const s = clamp(this.goal.s + by, this.all.s - 0.12, CLOSEST);
    if (by < 0 && s <= this.all.s + 0.02) return this.back();
    if (s === this.goal.s) return;
    // (the point under the pointer stays there)
    this.probe.look(this.goal);
    const a = this.probe.floor(x, y);
    this.probe.look({ ...this.goal, s });
    const b = this.probe.floor(x, y);
    if (a && b) {
      // (between two threads the nearest one comes there: there is nothing to come closer to)
      const [dx, dz] = by > 0 ? toZone(a, this.spots()) : [0, 0];
      const part = 1 - Math.exp(-2 * by);
      this.goal.x += a.x - b.x + part * dx;
      this.goal.z += a.z - b.z + part * dz;
    }
    this.goal.s = s;
    this.mode = "free";
    this.keep(PASSING);
    this.wake();
  }

  /** The map of each thread for this panel; one that was there is only changed where it has to be. */
  private mapped({ zones }: Model): Maps {
    return new Map(
      zones.map((zone) => {
        const { id, steps, goal, people } = zone;
        const route = routeOf(steps, goal !== null, this.unfolded.has(id), this.held.get(id));
        route.met = route.goal && people.some(({ at }) => at === null || !route.steps.has(at));
        const edge = this.room(zone, route);
        this.edges.set(id, edge);
        const panel = { ...this.size, ...edge, text: this.names.k };
        const [needs, was] = [this.names.needs(id, route, this.sayNow), this.maps.get(id)?.at];
        // (with a goal, whoever is at no step stands there)
        const loose = route.goal ? 0 : people.filter(({ at }) => at === null || !route.steps.has(at)).length;
        const at =
          zones.length === 1 && loose ? crewed(route, needs, panel, loose, was) : lay(route, needs, panel, was);
        return [id, { route, at }];
      }),
    );
  }

  private put3d(first: boolean) {
    if (!this.model || !this.loop.shown) return;
    this.maps = this.mapped(this.model);
    const shapes = this.model.zones.map((zone): Shape => {
      const { route, at } = this.maps.get(zone.id)!;
      const lines = (w: number) => this.names.told(zone, route, w, 4, "", this.sayNow).lines;
      return {
        id: zone.id,
        w: at.plan.w,
        d: at.plan.d,
        s: at.s,
        people: zone.front.length,
        folk: this.names.folk(zone, route, at.plan.nodes),
        lines,
      };
    });
    this.lot = arrange(shapes, this.model.links, this.kept, this.size, this.names.k, this.probe);
    const { places } = this.lot;
    this.things.set(this.model, places, this.maps);
    if (this.hovered && (this.hovered.kind === "job" ? this.hovered.out : !this.hovered.live)) this.hovered = null;
    const is = JSON.stringify([...places]);
    if (is !== this.shape) {
      this.shape = is;
      this.refit();
    }
    if (first) this.settle();
    else this.wake();
  }

  private redraw = () => {
    this.dirty = true;
    this.quiet = false;
    this.draw(0, false);
  };

  private layoutForSize(w: number, h: number, back: boolean) {
    this.names.measure();
    if (!this.model) {
      Object.assign(this.backing.settled, { w, h });
      return;
    }
    const turn = this.aspect ? w / h / this.aspect : 1;
    // (the list below gets a line more or less just when something moves here: that goes on)
    const same = !!this.backing.settled.w && w === this.backing.settled.w;
    const other = !this.backing.settled.w || this.backing.settled.w < SLIM !== w < SLIM || turn > 1.6 || turn < 1 / 1.6;
    if (other) {
      this.aspect = w / h;
      this.edges = new Map();
      this.kept = fresh();
      this.maps = new Map();
      this.held.clear();
    }
    Object.assign(this.backing.settled, { w, h });
    this.shape = "";
    // (what happened while nobody saw it is not played now: everything is where it belongs)
    if (back) {
      this.held.clear();
      instantly(() => this.put3d(true));
    } else this.put3d(other || !same);
    this.dirty = true;
    this.quiet = false;
    // (a canvas that changes its size is empty: it is filled before anybody sees it)
    this.draw(0, back);
  }

  private finishResize() {
    if (!this.loop.shown || !this.size.w || !this.size.h) return;
    this.backing.fit(this.size.w, this.size.h, Math.min(2, devicePixelRatio), this.redraw);
    this.layoutForSize(this.size.w, this.size.h, false);
  }

  private resize(rw?: number, rh?: number) {
    const [w, h] = rw !== undefined && rh !== undefined ? [rw, rh] : [this.host.clientWidth, this.host.clientHeight];
    if (!w || !h || document.hidden) {
      this.backing.cancel();
      // (`size` stays: a panel that comes back as it was keeps its arrangement)
      this.loop.hide();
      this.hovered = null;
      return;
    }
    const back = !this.loop.shown;
    const ratio = Math.min(2, devicePixelRatio);
    // The observer's initial notification follows the first synchronous draw.
    // Resizing the canvas to itself clears it and repeats the whole layout.
    if (!back && this.backing.exact && w === this.size.w && h === this.size.h && this.backing.matches(w, h, ratio))
      return;
    this.loop.show();
    Object.assign(this.size, { w, h });
    if (this.model && this.lot && !back && this.backing.settled.w) {
      this.backing.fit(w, h, ratio);
      this.refitFast();
      this.redraw();
      this.backing.schedule(() => this.finishResize());
      return;
    }
    this.backing.cancel();
    this.backing.fit(w, h, ratio, this.redraw);
    this.layoutForSize(w, h, back);
  }

  private light() {
    const P = PALETTE[this.dark ? "dark" : "light"];
    this.far.set(P.far);
    this.ground.material.uniforms.f.value.set(P.far);
    this.ground.material.uniforms.n.value.set(P.near);
    this.sun.intensity = P.sun;
    this.sky.intensity = P.sky;
    this.host.style.setProperty("--space-air", P.far.getStyle());
    this.wake();
  }

  api(): Omit<Space, "stop"> {
    return {
      set: (next, known = true) => {
        // On a cold switch the thread names and goals are already available.
        // Show them once, without guessing who is at work, until both reads finish.
        if (this.model === next || (!known && (this.model || !next.zones.length))) return;
        const first = !this.model?.zones.length || this.preview;
        if (this.preview) {
          // The completed office gets the same layout as a warm visit.
          this.kept = fresh();
          this.maps.clear();
          this.shape = "";
        }
        this.preview = !known;
        this.model = known ? next : { ...next, zones: next.zones.map((z) => ({ ...z, people: [], front: [] })) };
        if (!this.loop.shown) return;
        for (const zone of next.zones) {
          const map = this.maps.get(zone.id);
          if (map && this.things.glad(zone).length) this.held.set(zone.id, map.route);
        }
        this.put3d(first);
        if (first) this.draw(0, true);
      },
      say: (next) => {
        this.sayNow = next;
        this.wake();
      },
      focus: (id) => {
        // (the thread of the whole project was chosen here: for the app that is all of them)
        if (id === null && this.want === this.calls.home && this.mode === "follow") return;
        if (id === this.want && this.mode === "follow") return;
        this.go(id);
      },
      act: (act) => {
        if (!this.loop.shown) return;
        for (const to of act.to) this.things.hand(act.who, to);
        this.wake();
      },
      theme: (next) => {
        this.dark = next;
        this.light();
      },
      frames: () => this.frameCount,
    };
  }
}

/** Throws where nothing can be drawn in 3D, and then leaves nothing behind. */
export function mountSpace(host: HTMLElement, calls: Calls): Space {
  const ends: (() => void)[] = [];
  const meshes: (() => void)[] = [];
  const stage = takeStage();
  /** Gives back all that was made, the last first. */
  const stop = (switching = false) => {
    if (!ends.length) return;
    for (const end of ends.splice(0).reverse()) end();
    host.replaceChildren();
    releaseStage(stage, switching, () => meshes.forEach((end) => end()));
  };
  try {
    const runtime = new SpaceRuntime(host, calls, stage, (end, mesh) => (mesh ? meshes : ends).push(end));
    return { ...runtime.api(), stop };
  } catch (e) {
    stop();
    throw e;
  }
}
