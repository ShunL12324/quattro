// From where the rooms are looked at: one angle for the whole app, kept across restarts. A drag in a room turns it,
// and it glides out; a double click on free floor or Shift+Home goes home, Shift+arrows turn it by keys.
import { reduced } from "../../../design/motion";
import { HOME, type View } from "../floor";

const KEPT = "quattro.officeView";
/** How high somebody looks from: never along the floor, never straight down. */
const LOW = (16 * Math.PI) / 180;
const HIGH = (62 * Math.PI) / 180;
/** A press is a drag after so many pixels. */
const STARTS = 5;
/** How quickly the glide after a drag runs out, and the way home (a second). */
const GLIDE = 4.5;
const BACK = 7;
const KEY = (15 * Math.PI) / 180;

const near = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const within = (v: View): View => ({ turn: near(v.turn), tilt: Math.min(HIGH, Math.max(LOW, v.tilt)) });

function kept(): View {
  try {
    const v = JSON.parse(localStorage.getItem(KEPT) ?? "null") as View | null;
    if (v && Number.isFinite(v.turn) && Number.isFinite(v.tilt)) return within(v);
  } catch {
    // (what is kept there is not ours: start at home)
  }
  return HOME;
}

export let view: View = kept();
const watching = new Set<(v: View) => void>();
/** Calls `see` whenever the angle changes. Returns what stops it. */
export function onView(see: (v: View) => void): () => void {
  watching.add(see);
  return () => void watching.delete(see);
}

let frame = 0;
let next: (() => boolean) | null = null;
/** Runs `step` in every picture until it says it is done. */
function play(step: () => boolean) {
  next = step;
  frame ||= requestAnimationFrame(function run() {
    frame = 0;
    if (next?.()) next = null;
    for (const see of [...watching]) see(view);
    if (next) frame = requestAnimationFrame(run);
    else localStorage.setItem(KEPT, JSON.stringify(view));
  });
}
const seconds = () => {
  let last = performance.now();
  return () => {
    const now = performance.now();
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    return dt;
  };
};

/** Goes there softly, the short way round. */
function goTo(to: View) {
  const since = seconds();
  play(() => {
    const k = reduced() ? 1 : 1 - Math.exp(-BACK * since());
    const [a, b] = [near(to.turn - view.turn), to.tilt - view.tilt];
    if (Math.abs(a) < 0.002 && Math.abs(b) < 0.002) {
      view = to;
      return true;
    }
    view = within({ turn: view.turn + a * k, tilt: view.tilt + b * k });
    return false;
  });
}
export const goHome = () => goTo(HOME);
export const isHome = () => Math.abs(near(view.turn - HOME.turn)) < 0.01 && Math.abs(view.tilt - HOME.tilt) < 0.01;

let aim: View | null = null;
function key(e: KeyboardEvent) {
  if (!e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
  const at = e.target as HTMLElement;
  if (!at.closest?.(".team-surface, .office-page") || at.closest("input, textarea, select, [contenteditable]")) return;
  const by = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 0.5], ArrowDown: [0, -0.5] }[e.key];
  if (!by && e.key !== "Home") return;
  e.preventDefault();
  // (every room on the page listens: once is enough)
  e.stopImmediatePropagation();
  // (pressed again on the way: from where the last one leads)
  const from = next && aim ? aim : view;
  aim = by ? within({ turn: from.turn + by[0] * KEY, tilt: from.tilt + by[1] * KEY }) : HOME;
  goTo(aim);
}

/** Lets a room be turned with the pointer, and by keys while the focus is beside it. */
export function turnable(room: HTMLElement, signal: AbortSignal) {
  // (its own listener: the same one twice would go with the first room that closes)
  document.addEventListener("keydown", (e) => key(e), { capture: true, signal });
  room.addEventListener("dblclick", (e) => !(e.target as HTMLElement).closest(".office-figure") && goHome(), {
    signal,
  });
  room.addEventListener(
    "pointerdown",
    (down) => {
      if (down.button !== 0 || !down.isPrimary) return;
      // (a room that still glides stops under the hand)
      if (next) play(() => true);
      // (a drag goes on until it is let go, whatever changes in the room meanwhile)
      const over = new AbortController();
      const on = { signal: over.signal };
      // (half a turn from one edge of the room to the other)
      const per = Math.PI / room.clientWidth;
      let [x, y, dragging] = [down.clientX, down.clientY, false];
      let last = performance.now();
      let speed = { turn: 0, tilt: 0 };
      const move = (e: PointerEvent) => {
        // (let go outside, before it was a drag)
        if (!e.buttons) return up();
        const [dx, dy] = [e.clientX - x, e.clientY - y];
        if (!dragging) {
          if (Math.hypot(dx, dy) < STARTS) return;
          dragging = true;
          aim = null;
          room.setPointerCapture(e.pointerId);
          room.classList.add("turning");
          speed = { turn: 0, tilt: 0 };
        }
        [x, y] = [e.clientX, e.clientY];
        const now = performance.now();
        const dt = Math.max(0.001, (now - last) / 1000);
        last = now;
        const to = within({ turn: view.turn - dx * per, tilt: view.tilt + dy * per * 0.7 });
        // (an even speed over the last few moves)
        const k = 1 - Math.exp(-dt / 0.04);
        speed.turn += (near(to.turn - view.turn) / dt - speed.turn) * k;
        speed.tilt += ((to.tilt - view.tilt) / dt - speed.tilt) * k;
        view = to;
        play(() => true);
      };
      const up = () => {
        over.abort();
        if (!dragging) return;
        room.classList.remove("turning");
        // the click that ends a drag opens nobody and nothing
        const stop = (e: Event) => {
          e.preventDefault();
          e.stopPropagation();
        };
        window.addEventListener("click", stop, { capture: true, once: true });
        setTimeout(() => window.removeEventListener("click", stop, { capture: true }));
        // (held still before letting go: it stays there)
        if (performance.now() - last > 80 || reduced()) return;
        const since = seconds();
        play(() => {
          const dt = since();
          view = within({ turn: view.turn + speed.turn * dt, tilt: view.tilt + speed.tilt * dt });
          const e = Math.exp(-GLIDE * dt);
          speed = { turn: speed.turn * e, tilt: speed.tilt * e };
          return Math.hypot(speed.turn, speed.tilt) < 0.02;
        });
      };
      room.addEventListener("pointermove", move, on);
      room.addEventListener("pointerup", up, on);
      room.addEventListener("pointercancel", up, on);
    },
    { signal },
  );
}
