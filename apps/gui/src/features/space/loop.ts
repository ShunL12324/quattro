// When the space is drawn: only while something asks for it, no oftener than the eye needs, and never while it is hidden.

/** The least time between two pictures, in ms. A screen shows only whole pictures of its own, so of 60 and 120 a second
 *  60 are drawn, of 144 72, and of 165 82: never fewer than 60 on these. */
const LEAST = 11;
/** Wait between working-figure pictures (typing, reading, spinning gear), in ms: about 18–20 a second. */
const WORK = 45;
/** Wait between slow pictures (quiet loops and breathing sleepers), in ms: about 10–12 a second. */
const SLOW = 83;

/** `draw`: one picture, so many seconds after the one before. */
export class Loop {
  private asked = 0;
  private waited: ReturnType<typeof setTimeout> | undefined;
  private waitMs = 0;
  private paced = 0;
  private last = 0;
  private on = false;

  constructor(private draw: (seconds: number) => void) {}

  /** Asks for a picture; nothing comes of it while the space is hidden. Always goes before a paced wait. */
  ask() {
    if (!this.on) return;
    if (this.waited !== undefined) {
      clearTimeout(this.waited);
      this.waited = undefined;
      this.waitMs = 0;
    }
    this.paced = 0;
    if (!this.asked) this.asked = requestAnimationFrame(this.frame);
  }
  /** Asks for a picture later, for ongoing working figures; preempts a slower wait, yields to `ask()`. */
  work() {
    this.later(WORK);
  }
  /** Asks for a picture later, for slow movement; ignored if a faster one is already on the way. */
  slow() {
    this.later(SLOW);
  }
  private later(ms: number) {
    if (!this.on || this.asked) return;
    if (this.waited !== undefined) {
      if (this.waitMs <= ms) return;
      clearTimeout(this.waited);
    }
    this.waitMs = ms;
    this.waited = setTimeout(() => {
      this.waited = undefined;
      this.waitMs = 0;
      if (!this.on || this.asked) return;
      this.paced = ms;
      this.asked = requestAnimationFrame(this.frame);
    }, ms);
  }
  get shown() {
    return this.on;
  }
  show() {
    this.on = true;
  }
  /** A picture already asked for does not come either. */
  hide() {
    this.on = false;
    cancelAnimationFrame(this.asked);
    this.asked = 0;
    if (this.waited !== undefined) {
      clearTimeout(this.waited);
      this.waited = undefined;
      this.waitMs = 0;
    }
    this.paced = 0;
  }
  private frame = (now: number) => {
    this.asked = 0;
    const paced = this.paced;
    this.paced = 0;
    if (!paced && now - this.last < LEAST) return this.ask();
    // (after a rest the first step is as long as any other; a paced picture carries the real time passed)
    const elapsed = now - this.last;
    const step = paced
      ? this.last
        ? Math.min(250, Math.max(1000 / 60, elapsed))
        : paced
      : elapsed > 100
        ? 1000 / 60
        : Math.min(50, elapsed);
    this.last = now;
    this.draw(step / 1000);
  };
}
