// When the space is drawn: only while something asks for it, no oftener than the eye needs, and never while it is hidden.

/** The least time between two pictures, in ms. A screen shows only whole pictures of its own, so of 60 and 120 a second
 *  60 are drawn, of 144 72, and of 165 82: never fewer than 60 on these. */
const LEAST = 11;
/** Wait between slow pictures (breathing sleepers), in ms: about 10–12 a second instead of 60–82. */
const SLOW = 83;

/** `draw`: one picture, so many seconds after the one before. */
export class Loop {
  private asked = 0;
  private waited: ReturnType<typeof setTimeout> | undefined;
  private paced = false;
  private last = 0;
  private on = false;

  constructor(private draw: (seconds: number) => void) {}

  /** Asks for a picture; nothing comes of it while the space is hidden. Always goes before a slow wait. */
  ask() {
    if (!this.on) return;
    if (this.waited !== undefined) {
      clearTimeout(this.waited);
      this.waited = undefined;
    }
    this.paced = false;
    if (!this.asked) this.asked = requestAnimationFrame(this.frame);
  }
  /** Asks for a picture later, for slow movement; ignored if a faster one is already on the way. */
  slow() {
    if (!this.on || this.asked || this.waited !== undefined) return;
    this.waited = setTimeout(() => {
      this.waited = undefined;
      if (!this.on || this.asked) return;
      this.paced = true;
      this.asked = requestAnimationFrame(this.frame);
    }, SLOW);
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
    }
    this.paced = false;
  }
  private frame = (now: number) => {
    this.asked = 0;
    const paced = this.paced;
    this.paced = false;
    if (!paced && now - this.last < LEAST) return this.ask();
    // (after a rest the first step is as long as any other; a slow picture carries the real time passed)
    const elapsed = now - this.last;
    const step = paced
      ? this.last
        ? Math.min(250, Math.max(1000 / 60, elapsed))
        : SLOW
      : elapsed > 100
        ? 1000 / 60
        : Math.min(50, elapsed);
    this.last = now;
    this.draw(step / 1000);
  };
}
