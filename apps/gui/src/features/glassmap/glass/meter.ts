// How long the graphics card works on something. The page itself is not told; a fence behind the work says when it is done.

/** A glance at the fence every so many ms. */
const GLANCE = 2;
const SLOW_PEOPLE = 9;

export class Meter {
  private since = 0;
  private last: WebGLSync | null = null;
  private total = 0;
  private peopleMs = 0;

  constructor(private gl: WebGL2RenderingContext) {}

  private fence(): WebGLSync | null {
    const sync = this.gl.fenceSync(this.gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    this.gl.flush();
    return sync;
  }
  private done(sync: WebGLSync): boolean {
    if (this.gl.isContextLost()) return true;
    return this.gl.clientWaitSync(sync, 0, 0) !== this.gl.TIMEOUT_EXPIRED;
  }
  private after(sync: WebGLSync | null, then: (ms: number) => void) {
    const from = performance.now();
    const look = () => {
      if (sync && !this.done(sync)) {
        setTimeout(look, GLANCE);
        return;
      }
      this.gl.deleteSync(sync);
      then(performance.now() - from);
    };
    setTimeout(look, 0);
  }

  /** Nothing is waiting in front of the graphics card. */
  free(): boolean {
    return !this.last;
  }

  begin() {
    this.total = 0;
    this.since = performance.now();
  }
  /** Behind each piece of a picture. */
  mark() {
    const sync = (this.last = this.fence());
    this.after(sync, (ms) => {
      this.total += ms;
      if (this.last === sync) this.last = null;
    });
  }
  /** Behind the last piece: what all of them took together, without the waiting in between. */
  end(then: (ms: number) => void) {
    const wall = this.since;
    this.after(this.fence(), () => then(Math.min(this.total, performance.now() - wall)));
  }

  people() {
    if (this.last) return;
    const sync = (this.last = this.fence());
    this.after(sync, (ms) => {
      if (this.last === sync) this.last = null;
      this.peopleMs += (ms - this.peopleMs) * 0.1;
    });
  }
  /** The moving people alone keep the graphics card busy: fewer pictures of them. */
  get slowPeople(): boolean {
    return this.peopleMs > SLOW_PEOPLE;
  }
}
