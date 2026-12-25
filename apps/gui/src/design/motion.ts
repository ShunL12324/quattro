// Motion primitives of the design system (design/js/kit.js, flow.js, choreography.js), typed for
// the app. Native Web Animations timed by the CSS motion tokens of design/css/tokens.css:
//   durations  --touch 80 · --fade 140 · --step 200 · --shift 240 · --beat 42 (stagger)
//   easings    --ease (arrive) · --settle (settle in, no overshoot) · --flow (travel) · --cross (cross-fade)
// Nothing springs back past its end: no overshoot curves anywhere.
// Reduced motion is the app's motion setting (<html data-motion>, "full" by default), not the OS.

export type Duration = "touch" | "fade" | "step" | "shift" | number;
export type Easing = "ease" | "settle" | "flow" | "cross";

const root = () => document.documentElement;

// The motion tokens are static on :root (design/css/tokens.css), so each is read once. A read right
// after a commit forced a style recalc of the whole page before every animation (#card-498). An
// empty value (stylesheet not applied yet) is not kept.
const tokens = new Map<string, string>();

/** The value of a design token (`token("step")` → "260ms"). */
export const token = (name: string) => {
  let value = tokens.get(name);
  if (value === undefined) {
    value = getComputedStyle(root())
      .getPropertyValue("--" + name)
      .trim();
    if (value) tokens.set(name, value);
  }
  return value;
};

/** Whether the app's motion setting is "reduce". */
export const reduced = () => root().dataset.motion === "reduce";

/** A CSS time in milliseconds. The production build minifies `200ms` to `.2s`, so the unit counts. */
export const toMs = (time: string) => {
  const n = parseFloat(time);
  if (!Number.isFinite(n)) return 0;
  return /\ds\s*$/.test(time.trim()) ? n * 1000 : n;
};

/** A duration in milliseconds: a number as is, a token name by its current CSS value. */
export const ms = (d: Duration) => (typeof d === "number" ? d : toMs(token(d)));

/**
 * Plays keyframes on an element with token timing. Nothing plays (undefined) under reduced motion:
 * the element is simply in its end state, so callers set that state themselves.
 */
export function animate(
  el: Element | null | undefined,
  frames: Keyframe[],
  duration: Duration = "step",
  ease: Easing = "ease",
  lag = 0,
): Animation | undefined {
  if (!el || reduced()) return;
  return el.animate(frames, { duration: ms(duration), easing: token(ease), delay: lag, fill: "backwards" });
}

/** A pause inside a choreography; no wait under reduced motion. */
export const delay = (duration: Duration) =>
  new Promise<void>((done) => setTimeout(done, reduced() ? 0 : ms(duration)));

/**
 * Arrives into place: fades in from a small offset. No blur: an animated filter keeps the whole
 * animation off the compositor, about 50 ms of main thread for each step of a member (#card-1074).
 */
export const arrive = (el: Element | null | undefined, dx = 0, dy = 8, lag = 0) =>
  animate(
    el,
    [
      { opacity: 0, translate: `${dx}px ${dy}px` },
      { opacity: 1, translate: "none" },
    ],
    "step",
    "ease",
    lag,
  );

/** Text or a chip revealed in place (streamed words, a changed label). */
export const reveal = (el: Element | null | undefined, lag = 0) =>
  animate(
    el,
    [
      { opacity: 0, translate: "0 4px" },
      { opacity: 1, translate: "none" },
    ],
    "step",
    "ease",
    lag,
  );

/** Rows arriving one after another; the stagger stops growing after the sixth row. */
export function cascade(els: Iterable<Element>, lag = 0) {
  if (reduced()) return;
  [...els].forEach((el, i) => arrive(el, 0, 9, lag + Math.min(i, 6) * 32));
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Changes a number in place: only the digits that change roll (up), aligned from the right so a carry
 * digit enters without moving the other columns. Needs `.reel` styles (styles/base.css) and tabular figures.
 */
export function roll(node: HTMLElement, value: string | number) {
  const next = String(value);
  const prev = node.dataset.value ?? node.textContent ?? "";
  if (next === prev) return;
  node.dataset.value = next;
  node.setAttribute("aria-label", next);
  if (reduced()) {
    node.textContent = next;
    return;
  }
  node.innerHTML = [...next]
    .map((ch, j) => {
      const before = prev[j + prev.length - next.length] ?? "";
      if (ch === before || !/\d/.test(ch)) return esc(ch);
      return `<span class="reel" aria-hidden="true"><span>${esc(before)}</span><span>${ch}</span></span>`;
    })
    .join("");
  node.querySelectorAll<HTMLElement>(".reel").forEach((reel) => {
    const [out, into] = [reel.firstElementChild, reel.lastElementChild];
    const run = animate(out, [{ translate: "0 0" }, { translate: "0 -100%" }]);
    animate(into, [{ translate: "0 100%" }, { translate: "none" }]);
    if (run) run.onfinish = () => reel.replaceWith(into?.textContent ?? "");
  });
}

/**
 * Carries a copy of `source` to `target` (a file into the library, a check into a progress ring):
 * the copy travels on --flow and shrinks into the target; the real elements do not move.
 */
export function carry(source: Element | null | undefined, target: Element | null | undefined, scale = 0.4) {
  if (!source || !target || reduced()) return;
  const from = source.getBoundingClientRect(),
    to = target.getBoundingClientRect();
  const dx = to.x + to.width / 2 - from.x - from.width / 2;
  const dy = to.y + to.height / 2 - from.y - from.height / 2;
  const copy = source.cloneNode(true) as HTMLElement;
  copy.setAttribute("aria-hidden", "true");
  copy.style.cssText = `position:fixed;left:${from.x}px;top:${from.y}px;width:${from.width}px;height:${from.height}px;margin:0;pointer-events:none;z-index:var(--z-toast)`;
  document.body.append(copy);
  const run = animate(
    copy,
    [
      { transform: "none", opacity: 1 },
      { transform: `translate(${dx}px,${dy}px) scale(${scale})`, opacity: 0.2 },
    ],
    "shift",
    "flow",
  );
  if (run) run.onfinish = run.oncancel = () => copy.remove();
  else copy.remove();
}

/** Jumps every running finite animation to its end (switching to reduced motion mid-flight). */
export function finishMotion() {
  for (const a of document.getAnimations()) {
    if (Number.isFinite(a.effect?.getComputedTiming().endTime)) a.finish();
  }
}

/**
 * What leaves stays drawn for its exit: a copy of `el` at its place on screen, inside a clipping box
 * over `frame` (a shallow copy of `frame`, so the copy keeps the variables and look it inherits
 * there), plays the CSS exit animation `cls` and is removed when it ends. The copy takes no input
 * and replays none of its own entrances (`.outgoing`). Nothing under reduced motion.
 */
export function leaveCopy(el: HTMLElement | null | undefined, frame: HTMLElement | null | undefined, cls: string) {
  const host = frame?.parentElement;
  if (!el || !frame || !host || reduced()) return;
  const f = frame.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const box = frame.cloneNode(false) as HTMLElement;
  box.removeAttribute("id");
  box.removeAttribute("role");
  box.setAttribute("aria-hidden", "true");
  Object.assign(box.style, {
    position: "absolute",
    width: `${f.width}px`,
    height: `${f.height}px`,
    margin: "0",
    overflow: "hidden",
    pointerEvents: "none",
    zIndex: "1",
  });
  const copy = el.cloneNode(true) as HTMLElement;
  copy.hidden = false;
  for (const node of [copy, ...copy.querySelectorAll("[id]")]) node.removeAttribute("id");
  Object.assign(copy.style, {
    position: "absolute",
    left: `${r.left - f.left}px`,
    top: `${r.top - f.top}px`,
    width: `${r.width}px`,
    margin: "0",
  });
  copy.classList.add("outgoing", cls);
  box.append(copy);
  host.append(box);
  // placed over the frame, measured from the box's own containing block
  const cb = (box.offsetParent as HTMLElement | null) ?? document.body;
  const c = cb.getBoundingClientRect();
  box.style.left = `${f.left - c.left - cb.clientLeft}px`;
  box.style.top = `${f.top - c.top - cb.clientTop}px`;
  const done = () => box.remove();
  copy.addEventListener("animationend", done, { once: true });
  // a missed animationend (the window hidden mid-way) never leaves the copy behind
  setTimeout(done, 1000);
}

/** What a still copy keeps of a piece in motion (design/js/flow.js reshapeFrom). */
const STILL = ["opacity", "rotate", "translate", "scale", "transform", "filter"];
/** How far a reshaping box's clip reaches past its sides and top (a focus ring, the crown). */
const BLEED = 8;
/** From a box's top to where the next box shows, both as drawn; the box's height for the last. */
const spaceOf = (el: Element) =>
  (el.nextElementSibling?.getBoundingClientRect().top ?? el.getBoundingClientRect().bottom) -
  el.getBoundingClientRect().top;
/** The motion of each reshaping box, cancelled when it changes shape again. */
const reshaping = new WeakMap<HTMLElement, (Animation | undefined)[]>();

/**
 * A box whose content changes shape, as a member row going idle ↔ working (design/js/flow.js
 * reshapeFrom): read before the change, the returned function plays after it. Pieces marked
 * [data-keep] stay and glide to their new place; the rest leaves as a still copy over the box
 * (`.outgoing`), fading out while the new pieces fade in; and the space the box takes glides to its
 * new height: the boxes after it slide (a translate, so the compositor carries it through a busy
 * frame, and added to any other box's, so several flipping at once add up) and the box's clip follows
 * its edge. The box lays out its new content at once, so a flip back mid-way starts from what is on
 * screen. Nothing under reduced motion.
 */
export function reshapeFrom(el: HTMLElement | null | undefined): (() => void) | undefined {
  if (!el || reduced()) return;
  // the space it takes on screen: up to where the next box shows (that box may be mid-slide)
  const space = spaceOf(el);
  const kept = new Map<string, DOMRect>();
  for (const n of el.querySelectorAll<HTMLElement>("[data-keep]"))
    if (!n.closest(".outgoing")) kept.set(n.dataset.keep ?? "", n.getBoundingClientRect());
  // the copy keeps how each moving piece looks right now: a turning mark, a piece still arriving
  const copy = el.cloneNode(true) as HTMLElement;
  const from = [...el.querySelectorAll("*")];
  const to = [...copy.querySelectorAll<HTMLElement>("*")];
  for (const a of el.getAnimations({ subtree: true })) {
    const effect = a.effect as KeyframeEffect | null;
    const target = effect?.target;
    if (!target || target === el || effect.pseudoElement) continue;
    const twin = to[from.indexOf(target)];
    const style = getComputedStyle(target);
    for (const p of STILL) twin?.style.setProperty(p, style.getPropertyValue(p));
  }
  for (const n of copy.querySelectorAll(".outgoing, [popover]")) n.remove();
  for (const n of copy.querySelectorAll<HTMLElement>("[data-keep]")) n.style.visibility = "hidden";
  for (const n of [copy, ...copy.querySelectorAll("[id]")]) n.removeAttribute("id");
  copy.removeAttribute("aria-current");
  copy.setAttribute("aria-hidden", "true");
  copy.inert = true;
  copy.classList.add("outgoing");
  return () => {
    reshaping.get(el)?.forEach((a) => a?.cancel());
    const gap = space - spaceOf(el);
    const runs: (Animation | undefined)[] = [];
    if (Math.abs(gap) > 0.5) {
      const clip = (bottom: number) => `inset(-${BLEED}px -${BLEED}px ${bottom}px -${BLEED}px)`;
      runs.push(animate(el, [{ clipPath: clip(-gap) }, { clipPath: clip(0) }], "shift", "flow"));
      for (let n = el.nextElementSibling; n; n = n.nextElementSibling) {
        const slide = animate(n, [{ translate: `0 ${gap}px` }, { translate: "0 0" }], "shift", "flow");
        if (slide) (slide.effect as KeyframeEffect).composite = "add";
        runs.push(slide);
      }
    }
    for (const n of el.querySelectorAll<HTMLElement>("[data-keep]")) {
      const was = kept.get(n.dataset.keep ?? "");
      if (!was || n.closest(".outgoing")) continue;
      const now = n.getBoundingClientRect();
      const dx = was.x - now.x;
      const dy = was.y - now.y;
      if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5)
        runs.push(animate(n, [{ translate: `${dx}px ${dy}px` }, { translate: "none" }], "shift", "flow"));
    }
    const arriving = (box: Element): Element[] =>
      [...box.children].flatMap((c) =>
        c.matches("[data-keep], [popover], .outgoing") ? [] : c.querySelector("[data-keep]") ? arriving(c) : [c],
      );
    for (const n of arriving(el)) runs.push(animate(n, [{ opacity: 0 }, { opacity: 1 }], "step", "ease", 40));
    reshaping.set(el, runs);
    Object.assign(copy.style, {
      position: "absolute",
      left: `${-el.clientLeft}px`,
      top: `${-el.clientTop}px`,
      width: `${el.offsetWidth}px`,
      margin: "0",
      boxSizing: "border-box",
      background: "none",
      boxShadow: "none",
      zIndex: "1",
    });
    el.append(copy);
    const fade = animate(copy, [{ opacity: 1 }, { opacity: 0 }], "step", "cross");
    if (fade) fade.onfinish = fade.oncancel = () => copy.remove();
    else copy.remove();
  };
}
