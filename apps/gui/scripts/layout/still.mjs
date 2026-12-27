// What a view draws: pictures on any canvas, animation frames asked for, CSS and Web Animations that run. It looks
// at the browser's own calls, so a view needs nothing for it. (A canvas in a worker is not seen.)

/** Runs in the page: begins to count. */
function begin(sel) {
  const undo = [];
  const drawn = new Map(); // canvas → its animation frames with a drawing in them
  const loops = new Map(); // script → animation frames it asked for and got
  const started = new Set(); // animations begun since, in the view
  const view = () => [...document.querySelectorAll(sel)].filter(window.__layout.visible);
  const wrap = (owner, name, make) => {
    const was = Object.getOwnPropertyDescriptor(owner, name);
    if (typeof was?.value !== "function") return;
    owner[name] = make(was.value);
    undo.push(() => Object.defineProperty(owner, name, was));
  };
  const nameOf = (el) => {
    const classes = (e) => [e.tagName.toLowerCase(), ...e.classList].join(".");
    return el.parentElement ? `${classes(el.parentElement)} > ${classes(el)}` : `${classes(el)} (not in the page)`;
  };
  const paints = /^(clear|clearRect|draw.*|fill|fillRect|fillText|stroke|strokeRect|strokeText|putImageData)$/;
  for (const kind of [
    "CanvasRenderingContext2D",
    "OffscreenCanvasRenderingContext2D",
    "WebGLRenderingContext",
    "WebGL2RenderingContext",
  ]) {
    const proto = window[kind]?.prototype;
    for (const name of proto ? Object.getOwnPropertyNames(proto).filter((n) => paints.test(n)) : [])
      wrap(
        proto,
        name,
        (draw) =>
          function (...args) {
            const at = document.timeline.currentTime;
            if (!drawn.has(this.canvas)) drawn.set(this.canvas, new Set());
            drawn.get(this.canvas).add(at);
            return draw.apply(this, args);
          },
      );
  }
  wrap(window, "requestAnimationFrame", (ask) => (f) => {
    const lines = new Error().stack.split("\n").slice(2);
    const from = lines[0]?.match(/([^/\s(]+?)(\?[^:]*)?:\d+:\d+\)?$/)?.[1] ?? "a script";
    return ask.call(window, (now) => {
      loops.set(from, (loops.get(from) ?? 0) + 1);
      f(now);
    });
  });
  /** The animations running in the view that take long enough to be seen. */
  const running = () =>
    document
      .getAnimations()
      .filter((a) => a.playState === "running" && a.effect?.target && a.effect.getComputedTiming().duration > 50)
      .filter((a) => view().some((v) => v.contains(a.effect.target)))
      .map((a) => `${a.animationName ?? a.transitionProperty ?? "an animation"} on ${nameOf(a.effect.target)}`);
  const look = () => running().forEach((a) => started.add(a));
  const timer = setInterval(look, 30);
  window.__drawing = () => {
    clearInterval(timer);
    look();
    undo.forEach((f) => f());
    return {
      canvases: view().flatMap((v) => [...v.querySelectorAll("canvas")]).length,
      pictures: [...drawn].map(([c, at]) => ({
        what: c instanceof Element ? nameOf(c) : "a hidden canvas",
        n: at.size,
      })),
      loops: [...loops].map(([what, n]) => ({ what, n })),
      animations: [...started],
    };
  };
}

/** What is drawn in `ms` milliseconds, after `act` where something is to change: `{ canvases, pictures, loops, animations }`. */
export async function drawing(page, sel, ms, act) {
  await page.evaluate(begin, sel);
  await act?.();
  await page.waitForTimeout(ms);
  return page.evaluate(() => window.__drawing());
}

/** What is drawn in the view `sel` although nothing changes, in words; [] when all is still. */
export async function atRest(page, sel, settle = 3000) {
  await page.waitForTimeout(settle);
  const look = async () => {
    const { pictures, loops, animations } = await drawing(page, sel, 3000);
    return [
      ...pictures.map((p) => `${p.what} was drawn ${p.n} times in 3 s`),
      ...loops.map((l) => `${l.what} asked for ${l.n} animation frames in 3 s`),
      ...animations.map((a) => `${a} runs`),
    ];
  };
  // (on a busy computer the way to rest can take longer than that: only what still goes on then counts)
  return (await look()).length ? look() : [];
}

/**
 * What is drawn in the view `sel` when only a slow loop (such as breathing sleepers) should run, in words;
 * [] when only `canvas` draws within `[min, max]` in `ms`, rAF stays within `[min, max]`, and no animation runs.
 */
export async function atSlowRest(page, sel, { canvas, min, max, settle = 5500, ms = 3000 }) {
  await page.waitForTimeout(settle);
  const secs = `${ms / 1000} s`;
  const look = async () => {
    const { pictures, loops, animations } = await drawing(page, sel, ms);
    const out = [];
    const main = pictures.find((p) => p.what === canvas);
    const drawn = main?.n ?? 0;
    if (drawn < min || drawn > max) out.push(`${canvas} was drawn ${drawn} times in ${secs} (expected ${min}–${max})`);
    for (const p of pictures)
      if (p.what !== canvas) out.push(`${p.what} was drawn ${p.n} times in ${secs} (expected 0)`);
    const frames = loops.reduce((sum, l) => sum + l.n, 0);
    if (frames < min || frames > max)
      out.push(`requestAnimationFrame ran ${frames} times in ${secs} (expected ${min}–${max})`);
    for (const a of animations) out.push(`${a} runs`);
    return out;
  };
  // (on a busy computer the way to rest can take longer than that: only what still goes on then counts)
  return (await look()).length ? look() : [];
}
