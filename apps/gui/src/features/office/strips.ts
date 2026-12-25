import { reduced } from "../../design/motion";

// The beat of all moving pictures: ten times a second, one timer for the whole window. A CSS steps() animation would
// have the window draw sixty times a second for the same ten pictures, and moving each figure as an element of its
// own has the browser look at the styles of the page each time; so each room draws its figures on one canvas.
export const FRAMES = 10;
const EVERY = 1000 / FRAMES;

type Draw = (beat: number) => void;
const rooms = new Map<Element, Draw>();
const seen = new Set<Element>();
let timer = 0;
let beat = 0;
let watch: IntersectionObserver | undefined;

function turn() {
  beat = (beat + 1) % FRAMES;
  for (const el of seen) rooms.get(el)?.(beat);
}

/** Runs while a room is on the screen, the window is shown and motion is wanted. */
function check() {
  const on = seen.size > 0 && !document.hidden && !reduced();
  if (on && !timer) timer = window.setInterval(turn, EVERY);
  else if (!on && timer) {
    clearInterval(timer);
    timer = 0;
  }
}

/** Calls `draw` at each beat while `el` is on the screen. Returns what stops it. */
export function onBeat(el: Element, draw: Draw): () => void {
  if (!watch) {
    new MutationObserver(check).observe(document.documentElement, { attributeFilter: ["data-motion"] });
    document.addEventListener("visibilitychange", check);
    watch = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting && rooms.has(e.target)) seen.add(e.target);
        else seen.delete(e.target);
      }
      check();
    });
  }
  rooms.set(el, draw);
  watch.observe(el);
  return () => {
    watch!.unobserve(el);
    rooms.delete(el);
    seen.delete(el);
    check();
  };
}

/** The beat now, for a drawing outside of it. */
export const now = () => beat;
