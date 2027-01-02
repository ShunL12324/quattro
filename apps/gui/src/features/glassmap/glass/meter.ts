// How long the graphics card works on something. Its own clock tells it where there is one; else a fence behind the work
// says when it is done, which is known later than it was.

/** A glance at the fence every so many ms. */
const GLANCE = 2;
/** Without an answer after so many glances nobody waits for one. */
const ENOUGH = 500;

interface Clock {
  TIME_ELAPSED_EXT: number;
}

export class Meter {
  private clock: Clock | null;
  private query: WebGLQuery | null = null;
  private last: WebGLSync | null = null;
  private since = 0;

  constructor(private gl: WebGL2RenderingContext) {
    this.clock = gl.getExtension("EXT_disjoint_timer_query_webgl2") as Clock | null;
  }

  /** Nothing is waiting in front of the graphics card. */
  get free(): boolean {
    return !this.last;
  }

  /** In front of a piece of work. */
  begin() {
    const { gl, clock } = this;
    this.since = performance.now();
    if (!clock) return;
    this.query = gl.createQuery();
    gl.beginQuery(clock.TIME_ELAPSED_EXT, this.query);
  }

  /** Behind it: `then` is told how many ms it took. */
  end(then: (ms: number) => void) {
    const { gl, clock, query, since } = this;
    if (clock && query) gl.endQuery(clock.TIME_ELAPSED_EXT);
    this.query = null;
    const sync = (this.last = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0));
    gl.flush();
    let done = false;
    let wall = 0;
    let glances = 0;
    const look = () => {
      const over = gl.isContextLost() || ++glances > ENOUGH;
      if (!done && (over || !sync || gl.clientWaitSync(sync, 0, 0) !== gl.TIMEOUT_EXPIRED)) {
        done = true;
        wall = performance.now() - since;
        gl.deleteSync(sync);
        if (this.last === sync) this.last = null;
      }
      if (!done || (query && !over && !gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE))) {
        setTimeout(look, GLANCE);
        return;
      }
      const own = query && !over ? (gl.getQueryParameter(query, gl.QUERY_RESULT) as number) / 1e6 : 0;
      gl.deleteQuery(query);
      then(own > 0 ? own : wall);
    };
    setTimeout(look, 0);
  }
}
