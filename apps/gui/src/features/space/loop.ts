// When the space is drawn: only while something asks for it, no oftener than the eye needs, and never while it is hidden.

/** The least time between two pictures, in ms. A screen shows only whole pictures of its own, so of 60 and 120 a second
 *  60 are drawn, of 144 72, and of 165 82: never fewer than 60 on these. */
const LEAST = 11;

/** `draw`: one picture, so many seconds after the one before. */
export class Loop {
  private asked = 0;
  private last = 0;
  private on = false;

  constructor(private draw: (seconds: number) => void) {}

  /** Asks for a picture; nothing comes of it while the space is hidden. */
  ask() {
    if (this.on && !this.asked) this.asked = requestAnimationFrame(this.frame);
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
  }
  private frame = (now: number) => {
    this.asked = 0;
    if (now - this.last < LEAST) return this.ask();
    // (after a rest the first step is as long as any other)
    const step = now - this.last > 100 ? 1000 / 60 : Math.min(50, now - this.last);
    this.last = now;
    this.draw(step / 1000);
  };
}
