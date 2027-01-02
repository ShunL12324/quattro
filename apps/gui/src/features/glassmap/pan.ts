// Where the panel stands on the map, and how it gets from place to place: dragged, by the wheel, or gliding.
import type { Point2, Range } from "./sight";

/** How calmly it comes to a place, in ms: after the wheel, after letting go, and when somebody is taken somewhere. */
const CALM = { wheel: 55, loose: 210, glide: 150 };
/** Less than this is a click. */
const CLICK = 4;
/** How fast it is when it is let go is known from the last moments; no faster than this, in pixels for each ms. */
const MOMENT = 90;
const FASTEST = 3;

const within = (n: number, [least, most]: Range) => Math.min(most, Math.max(least, n));

export class Pan {
  /** Where it is. */
  at: Point2 = { x: 0, y: 0 };
  /** Nothing glides and nothing runs out. */
  still = false;
  private bounds: { x: Range; y: Range } = { x: [0, 0], y: [0, 0] };
  private aim: Point2 | null = null;
  private calm = CALM.wheel;
  private held: { from: Point2; at: Point2; far: boolean; trail: { t: number; x: number; y: number }[] } | null = null;

  limit(bounds: { x: Range; y: Range }) {
    this.bounds = bounds;
    this.at = this.inside(this.at);
    if (this.aim) this.aim = this.inside(this.aim);
  }

  inside({ x, y }: Point2): Point2 {
    return { x: within(x, this.bounds.x), y: within(y, this.bounds.y) };
  }

  /** At once. */
  put(to: Point2) {
    this.aim = null;
    this.at = this.inside(to);
  }

  /** The map under it has moved: what is seen stays. */
  shift({ x, y }: Point2) {
    this.at = { x: this.at.x + x, y: this.at.y + y };
    if (this.aim) this.aim = { x: this.aim.x + x, y: this.aim.y + y };
    if (this.held) this.held.from = { x: this.held.from.x + x, y: this.held.from.y + y };
  }

  private to(aim: Point2, calm: number) {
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

  /** False: there is nothing more in this direction. */
  wheel(dx: number, dy: number): boolean {
    const from = this.aim ?? this.at;
    const to = this.inside({ x: from.x + dx, y: from.y + dy });
    if (to.x === from.x && to.y === from.y) return false;
    this.to(to, CALM.wheel);
    return true;
  }

  // ---- By hand

  get dragging(): boolean {
    return !!this.held?.far;
  }

  press(x: number, y: number, t: number) {
    // (whoever stops the map does not mean the card below)
    const running = !!this.aim && Math.hypot(this.aim.x - this.at.x, this.aim.y - this.at.y) > CLICK;
    this.aim = null;
    this.held = { from: { x: this.at.x + x, y: this.at.y + y }, at: { x, y }, far: running, trail: [{ t, x, y }] };
  }

  drag(x: number, y: number, t: number) {
    const { held } = this;
    if (!held) return;
    held.far ||= Math.hypot(x - held.at.x, y - held.at.y) >= CLICK;
    if (!held.far) return;
    held.trail = [...held.trail.filter((p) => t - p.t < MOMENT), { t, x, y }];
    this.at = this.inside({ x: held.from.x - x, y: held.from.y - y });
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
      this.to({ x: this.at.x + speed(b.x - a.x), y: this.at.y + speed(b.y - a.y) }, CALM.loose);
    }
    return !held.far;
  }

  // ---- The clock

  get moves(): boolean {
    return !!this.aim;
  }

  /** So many ms later. */
  step(ms: number) {
    const { aim, at } = this;
    if (!aim) return;
    const k = 1 - Math.exp(-ms / this.calm);
    this.at = { x: at.x + (aim.x - at.x) * k, y: at.y + (aim.y - at.y) * k };
    if (Math.hypot(aim.x - this.at.x, aim.y - this.at.y) < 0.6) this.put(aim);
  }
}
