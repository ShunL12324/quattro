// Where the panel stands on the map and how close, and how it gets from place to place: dragged, by the wheel, or gliding.
import type { Point2, Range } from "./sight";

/** How calmly it comes to a place, in ms: closer or further away, after letting go, when somebody is taken somewhere, and
 *  back from beyond the end of the map. */
const CALM = { zoom: 70, loose: 210, glide: 150, back: 95 };
/** Less than this is a click. */
const CLICK = 4;
/** How fast it is when it is let go is known from the last moments; no faster than this, in pixels for each ms. */
const MOMENT = 90;
const FASTEST = 3;
/** Beyond the end of the map it gives less and less, and never so much. */
const GIVE = { most: 90, soft: 0.5 };

export interface Bounds {
  x: Range;
  y: Range;
}

const within = (n: number, [least, most]: Range) => Math.min(most, Math.max(least, n));
const both = (a: Point2, b: Point2, of: (a: number, b: number) => number): Point2 => ({
  x: of(a.x, b.x),
  y: of(a.y, b.y),
});
const plus = (a: number, b: number) => a + b;
const NONE: Point2 = { x: 0, y: 0 };

/** How far it gives when somebody pulls so far, and the other way round. */
const given = (d: number) => (Math.sign(d) * GIVE.most * Math.abs(d)) / (Math.abs(d) + GIVE.most / GIVE.soft);
const pulled = (d: number) =>
  (Math.sign(d) * (GIVE.most / GIVE.soft) * Math.abs(d)) / Math.max(1, GIVE.most - Math.abs(d));

export class Pan {
  /** How large the map is seen. */
  zoom = 1;
  /** Nothing glides, runs out or gives. */
  still = false;
  /** Where it is on the map, and how far beyond its end somebody has pulled it. */
  private base = NONE;
  private over = NONE;
  private boundsAt: (zoom: number) => Bounds = () => ({ x: [0, 0], y: [0, 0] });
  private zooms: Range = [1, 1];
  private aim: Point2 | null = null;
  private calm = CALM.glide;
  /** The point `on` the map stays under this point of the panel. */
  private closer: { to: number; eye: Point2; on: Point2; calm: number } | null = null;
  private held: { from: Point2; at: Point2; far: boolean; trail: { t: number; x: number; y: number }[] } | null = null;

  /** In the pixels of the panel, from the left and the top of the map as large as it is seen. */
  get at(): Point2 {
    return both(this.base, this.over, plus);
  }

  limit(boundsAt: (zoom: number) => Bounds, zooms: Range) {
    this.boundsAt = boundsAt;
    this.zooms = zooms;
    this.zoom = within(this.zoom, zooms);
    if (this.closer) this.closer.to = within(this.closer.to, zooms);
    this.base = this.inside(this.base);
    if (this.aim) this.aim = this.inside(this.aim);
  }

  private inside({ x, y }: Point2, zoom = this.zoom): Point2 {
    const bounds = this.boundsAt(zoom);
    return { x: within(x, bounds.x), y: within(y, bounds.y) };
  }

  /** At once. */
  put(to: Point2, zoom = this.zoom) {
    this.aim = this.closer = null;
    this.over = NONE;
    this.zoom = within(zoom, this.zooms);
    this.base = this.inside(to);
  }

  /** The map under it has moved: what is seen stays. */
  shift(by: Point2) {
    this.base = both(this.base, by, plus);
    if (this.aim) this.aim = both(this.aim, by, plus);
    if (this.held) this.held.from = both(this.held.from, by, plus);
    if (this.closer) this.closer.on = both(this.closer.on, by, (a, b) => a + b / this.zoom);
  }

  private to(aim: Point2, calm: number) {
    this.closer = null;
    if (this.still) {
      this.put(aim);
      return;
    }
    this.aim = this.inside(aim);
    this.calm = calm;
  }

  glide(to: Point2) {
    this.to(to, CALM.glide);
  }

  // ---- Closer and further away

  /** So many times as large, towards this point of the panel. */
  zoomBy(times: number, eye: Point2) {
    if (this.dragging) return;
    const to = within((this.closer?.to ?? this.zoom) * times, this.zooms);
    if (to !== (this.closer?.to ?? this.zoom)) this.come(to, eye, CALM.zoom);
  }

  /** To a place as it is when the map is seen so large. */
  fly(at: Point2, zoom: number) {
    const [from, to] = [this.zoom, within(zoom, this.zooms)];
    if (Math.abs(Math.log(to / from)) < 1e-3) {
      this.zoom = to;
      this.glide(at);
      return;
    }
    // (one point of the panel sees the same point of the map before and after)
    const goal = this.inside(at, to);
    const eye = both(goal, this.base, (b, a) => (b * from - a * to) / (to - from));
    this.come(to, eye, CALM.glide);
  }

  private come(to: number, eye: Point2, calm: number) {
    this.aim = null;
    const on = both(this.base, eye, (a, b) => (a + b) / this.zoom);
    if (this.still)
      this.put(
        both(on, eye, (a, b) => a * to - b),
        to,
      );
    else this.closer = { to, eye, on, calm };
  }

  // ---- By hand

  get dragging(): boolean {
    return !!this.held?.far;
  }

  press(x: number, y: number, t: number) {
    // (whoever stops the map does not mean the card below)
    const { aim, base, over } = this;
    const running = !!this.closer || (!!aim && Math.hypot(aim.x - base.x, aim.y - base.y) > CLICK);
    this.aim = this.closer = null;
    const from = { x: base.x + pulled(over.x) + x, y: base.y + pulled(over.y) + y };
    this.held = { from, at: { x, y }, far: running, trail: [{ t, x, y }] };
  }

  drag(x: number, y: number, t: number) {
    const { held } = this;
    if (!held) return;
    held.far ||= Math.hypot(x - held.at.x, y - held.at.y) >= CLICK;
    if (!held.far) return;
    held.trail = [...held.trail.filter((p) => t - p.t < MOMENT), { t, x, y }];
    const wished = { x: held.from.x - x, y: held.from.y - y };
    this.base = this.inside(wished);
    this.over = this.still ? NONE : both(wished, this.base, (a, b) => given(a - b));
  }

  /** True if it was a click. */
  letGo(t: number): boolean {
    const { held } = this;
    this.held = null;
    if (!held) return true;
    const trail = held.trail.filter((p) => t - p.t < MOMENT);
    if (held.far && trail.length > 1 && !this.still) {
      const [a, b] = [trail[0], trail[trail.length - 1]];
      const ms = Math.max(8, t - a.t);
      const speed = (d: number) => within(-d / ms, [-FASTEST, FASTEST]) * CALM.loose;
      this.to({ x: this.base.x + speed(b.x - a.x), y: this.base.y + speed(b.y - a.y) }, CALM.loose);
    }
    return !held.far;
  }

  // ---- The clock

  get moves(): boolean {
    return !!this.aim || !!this.closer || (!this.held && this.over !== NONE);
  }

  /** It comes closer or goes away: nothing has to lie on whole pixels now. */
  get zooming(): boolean {
    return !!this.closer;
  }

  /** So many ms later. True: it is somewhere else. */
  step(ms: number): boolean {
    const { aim, closer, base, over } = this;
    if (closer) this.approach(closer, ms);
    else if (aim) {
      const k = 1 - Math.exp(-ms / this.calm);
      this.base = both(base, aim, (a, b) => a + (b - a) * k);
      if (Math.hypot(aim.x - this.base.x, aim.y - this.base.y) < 0.6) {
        this.base = aim;
        this.aim = null;
      }
    }
    if (!this.held && over !== NONE) {
      const k = Math.exp(-ms / CALM.back);
      this.over = Math.hypot(over.x, over.y) * k < 0.5 ? NONE : { x: over.x * k, y: over.y * k };
    }
    return base !== this.base || over !== this.over;
  }

  private approach({ to, eye, on, calm }: NonNullable<Pan["closer"]>, ms: number) {
    this.zoom *= (to / this.zoom) ** (1 - Math.exp(-ms / calm));
    if (Math.abs(Math.log(to / this.zoom)) < 0.002) {
      this.zoom = to;
      this.closer = null;
    }
    this.base = this.inside(both(on, eye, (a, b) => a * this.zoom - b));
  }
}
