// Moving pictures: a strip holds ten frames side by side. One timer turns all of them ten times a second; a CSS
// steps() animation would have the window draw sixty times a second for the same ten pictures (#card-1079: 40 of them
// took about 35% of a core, this about 7%).
const FRAMES = 10;
const EVERY = 100;

const seen = new Map<HTMLElement, number>();
const waiting = new Map<Element, number>();
let timer = 0;
let beat = 0;
let watch: IntersectionObserver | undefined;
let still: MediaQueryList | undefined;

function turn() {
  beat = (beat + 1) % FRAMES;
  for (const [el, offset] of seen) el.style.transform = `translateX(${(-100 / FRAMES) * ((beat + offset) % FRAMES)}%)`;
}

/** Runs while a strip is on the screen, the window is shown and motion is wanted. */
function check() {
  const on = seen.size > 0 && !document.hidden && !still!.matches;
  if (on && !timer) timer = window.setInterval(turn, EVERY);
  else if (!on && timer) {
    clearInterval(timer);
    timer = 0;
  }
}

/** Plays a strip while it is on the screen, `offset` frames ahead of the others. Returns what stops it. */
export function play(el: HTMLElement, offset: number): () => void {
  if (!watch) {
    still = matchMedia("(prefers-reduced-motion: reduce)");
    still.addEventListener("change", check);
    document.addEventListener("visibilitychange", check);
    watch = new IntersectionObserver((entries) => {
      for (const e of entries) {
        const at = waiting.get(e.target);
        if (at !== undefined && e.isIntersecting) seen.set(e.target as HTMLElement, at);
        else seen.delete(e.target as HTMLElement);
      }
      check();
    });
  }
  waiting.set(el, offset);
  watch.observe(el);
  return () => {
    watch!.unobserve(el);
    waiting.delete(el);
    seen.delete(el);
    check();
  };
}
