// Each motion is performed by the glyph's own ink and ends at its original drawing.
// Coordinates and transform origins are in the SVG's local 24 × 24 viewBox.
(() => {
  // Native timelines also run when the handbook is opened offline.
  const token = (key, fallback) => getComputedStyle(document.documentElement).getPropertyValue(key).trim() || fallback;
  // A CSS time in ms; a minified build writes 200ms as .2s
  const toMs = (time) => parseFloat(time) * (/\ds\s*$/.test(time) ? 1000 : 1);
  const snappy = token("--ease", "ease-out"), gentle = token("--flow", "ease-in-out");
  const rest = "none", center = "12px 12px";
  const translate = (x, y) => `translate(${x}px,${y}px)`;
  const rotate = angle => `rotate(${angle}deg)`;

  // Two kinds of motion:
  //  pose    — the glyph moves to a pose and HOLDS it while hovered, then returns on
  //            leave (interruptible from the current transform).
  //  gesture — a one-off performance (draw, sweep, hop), played to the end, never cut.
  // Poses that are staggered across several parts, or flagged `once`, play as gestures.
  function track(target, frames, options = {}) {
    return { target, frames, duration: 300, delay: 0, step: 0, ease: snappy, ...options };
  }
  function gesture(target, poses, options = {}) {
    const { origin = center, box = "view-box", ...timing } = options;
    return track(target, poses.map(transform => ({ transform, transformOrigin: origin, transformBox: box })), timing);
  }
  const pose = (target, to, origin, opts = {}) => ({ target, pose: to, origin: origin || center, box: opts.box || "view-box", duration: 300, delay: 0, step: 0, once: false, ...opts });
  const rock = (target, angle, origin, opts) => pose(target, { r: angle }, origin, opts);
  const trace = (target, gap, opts) => track(target,
    [0, gap, 0].map(offset => ({ strokeDasharray: "1 2", strokeDashoffset: String(offset) })), opts);

  // The 「银雕」 motion vocabulary (vega, design-next/controls.css): each drawing names one. The
  // moving part (.part) holds a pose while hovered and springs home on leave; a whole glyph turns;
  // a stroke redraws; a spinner turns once.
  const partPose = (to, opts) => pose(".part", to, "center", { box: "fill-box", duration: 190, ...opts });
  const redraw = [trace(".part > path[pathLength]", .18, { duration: 240 })];
  const motions = {
    up: [partPose({ y: -2 })],
    rise: [partPose({ y: -2 })],
    lift: [partPose({ y: -2 })],
    down: [partPose({ y: 2 })],
    left: [partPose({ x: -2 })],
    right: [partPose({ x: 2 })],
    pin: [partPose({ x: 1, y: -1 })],
    open: [partPose({ x: 1, y: -1 })],
    flap: [partPose({ k: -7, x: 1, y: 1 })],
    clock: [pose(".part", { r: 55 }, center, { duration: 190 })],
    // one-off turns that end where the glyph's symmetry makes them look unmoved
    quarter: [gesture(".mv", [rest, rotate(90)], { duration: 300, ease: gentle })],
    tooth: [gesture(".mv", [rest, rotate(60)], { duration: 420, ease: gentle })],
    ray: [gesture(".mv", [rest, rotate(45)], { duration: 380, ease: gentle })],
    swing: [gesture(".mv", [rest, rotate(14), rotate(-10), rotate(5), rest], { origin: "12px 3px", duration: 520 })],
    rock: [gesture(".mv", [rest, rotate(-10), rotate(6), rest], { duration: 360 })],
    pop: [gesture(".mv", [rest, "scale(1.16)", rest], { duration: 300 })],
    glint: redraw,
    pulse: redraw,
    tick: redraw,
    spin: [gesture(".mv", [rest, rotate(360)], { duration: 600, ease: gentle })],
  };

  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  function reduceMotion(svg) {
    const mode = svg.closest("[data-motion]")?.dataset.motion;
    return mode === "reduce" || (mode !== "full" && reduced.matches);
  }

  // Gestures: lengthened to a readable minimum and eased as ONE continuous curve
  // (out-and-back keyframes use --flow, single sweeps use --ease).
  const SMOOTH = gentle;
  const MIN_MS = toMs(token("--step","200ms"));
  Q.iconTiming = name => {
    const recipe=motions[name]||motions[QIcons.ICONS[name].anim];
    const holds=recipe.some(item=>item.pose&&!item.once&&!item.step);
    return holds ? "停留 "+MIN_MS+" ms　回位 "+toMs(token("--fade","140ms"))+" ms"
      : "单笔最长 "+Math.max(MIN_MS,...recipe.map(item=>item.duration))+" ms";
  };
  const running = new Map();           // svg -> Set<Animation> (gestures in flight)
  function cancel(svg) {
    const group = running.get(svg);
    if (group) for (const animation of group) animation.cancel();
    running.delete(svg);
  }
  const transformOf = (st) => `translate(${st.x}px,${st.y}px) rotate(${st.r}deg) skewX(${st.k}deg) scale(${st.sx},${st.sy})`;
  const REST = { x: 0, y: 0, r: 0, k: 0, sx: 1, sy: 1 };
  const poseFrames = (item) => [rest, transformOf({ ...REST, ...item.pose }), rest]
    .map(transform => ({ transform, transformOrigin: item.origin, transformBox: item.box }));

  // Interrupt from the displayed matrix. Release always restores the authored SVG.
  const HOLD_IN = MIN_MS, HOLD_OUT = toMs(token("--fade","140ms"));
  const poseState = new Map();
  // A pose is held for as long as the pointer stays, so on an ordinary screen it moves by whole
  // pixels: between two of them the part would stand there blurred (#card-1954).
  function onPixels(node, pose) {
    const svg = node.closest("svg"), density = window.devicePixelRatio || 1;
    const perUnit = Number(svg.getAttribute("width")) * density / Number(svg.getAttribute("viewBox")?.split(" ")[2]);
    if (density >= 2 || !(perUnit > 0)) return pose;
    const whole = (v = 0) => Math.sign(v) * Math.round(Math.abs(v) * perUnit) / perUnit;
    return { ...pose, x: whole(pose.x), y: whole(pose.y) };
  }
  function still(node, transform = "", { origin = "", box = "" } = {}) {
    Object.assign(node.style, { transform, transformOrigin: origin, transformBox: box });
  }
  function holdTo(node, item, target, duration, delay) {
    const from = getComputedStyle(node).transform;
    poseState.get(node)?.cancel();
    const to = target === REST ? rest : transformOf({ ...REST, ...onPixels(node, target) });
    const run = node.animate([from, to].map(transform => ({
      transform, transformOrigin: item.origin, transformBox: item.box,
    })), { duration, delay, easing: snappy, fill: "both" });
    poseState.set(node, run);
    // An animation that only holds its end keeps the part on a layer of its own, which is drawn
    // blurred: so a pose that is reached becomes a plain style, and a part at rest has none.
    still(node);
    run.onfinish = () => {
      if (poseState.get(node) !== run) return;
      if (target === REST) poseState.delete(node);
      else still(node, to, item);
      run.cancel();
    };
  }
  const isHold = (item) => item.pose && !item.once && !item.step;
  const recipeOf = (svg) => {
    const name = Array.from(svg.classList).find(cls => cls.startsWith("ic-"))?.slice(3);
    return motions[name] || motions[svg.dataset.anim];
  };

  function play(svg) {
    // A live activity arc already turns in CSS. Don't spin it twice on row hover.
    if (reduceMotion(svg) || svg.matches('[data-state="working"] .ic-stage-active')) return;
    const recipe = recipeOf(svg);
    if (!recipe) return;
    for (const item of recipe) {
      if (!isHold(item)) continue;
      let nodes = svg.querySelectorAll(item.target);
      if (!nodes.length && item.target === ".mv") nodes = [svg];
      nodes.forEach((node) => holdTo(node, item, item.pose, HOLD_IN, item.delay));
    }
    if (running.has(svg)) return;     // a gesture is mid-flight: let it finish, don't restart
    const group = new Set();
    for (const item of recipe) {
      if (isHold(item)) continue;
      let nodes = svg.querySelectorAll(item.target);
      if (!nodes.length && item.target === ".mv") nodes = [svg];
      nodes.forEach((node, index) => {
        const frames = item.pose ? poseFrames(item) : typeof item.frames === "function" ? item.frames(node) : item.frames;
        const sweep = frames.length === 2;
        const animation = node.animate(frames.map(frame => ({ ...frame, easing: sweep ? item.ease : SMOOTH })), {
          duration: Math.max(MIN_MS, item.duration), delay: item.delay + item.step * index,
        });
        group.add(animation);
        animation.onfinish = animation.oncancel = () => {
          group.delete(animation);
          if (!group.size && running.get(svg) === group) running.delete(svg);
        };
      });
    }
    if (group.size) running.set(svg, group);
  }
  // Leaving: held poses return to rest. Gestures play to the end.
  function release(svg) {
    const recipe = recipeOf(svg);
    if (!recipe) return;
    for (const item of recipe) {
      if (!isHold(item)) continue;
      let nodes = svg.querySelectorAll(item.target);
      if (!nodes.length && item.target === ".mv") nodes = [svg];
      nodes.forEach((node) => poseState.has(node) && holdTo(node, item, REST, HOLD_OUT, 0));
    }
  }

  // The connectivity demo uses this public API to hold an actual disconnected
  // state. Hover previews are one-shots and never change that application state.
  Q.iconMotion = (svg, on) => {
    if (!svg) return;
    if (!svg.classList.contains("ic-link")) {
      if (on) play(svg);
      else release(svg);
      return;
    }
    cancel(svg);
    const group = new Set();
    // a held "disconnected" state: the link's two halves pull apart until it is released
    for (const [selector, property, value] of [[".part", "transform", on ? translate(-2, 2) : rest]]) {
      const node = svg.querySelector(selector);
      if (!node) continue;
      const previous = getComputedStyle(node)[property];
      node.style[property] = value;
      if (!reduceMotion(svg)) group.add(node.animate([{ [property]: previous }, { [property]: value }], { duration: toMs(token("--shift","240ms")), easing: snappy }));
    }
    if (group.size) {
      running.set(svg, group);
      Promise.allSettled([...group].map(animation => animation.finished)).then(() => {
        if (running.get(svg) === group) running.delete(svg);
      });
    }
  };

  const rows = ".icon-cell,.icon-big,.menu-item,.rail-item,.taskref,.task,.card,.file-row,.subnav a";
  const interactive = `button,a,summary,[role="button"],[role="tab"],[role="switch"],[role^="menuitem"],[role="option"],[role="link"],[tabindex]:not([tabindex="-1"]),${rows}`;
  const host = node => node instanceof Element ? node.closest(interactive) : null;
  let hovered = null;
  function enter(h) {
    if (!h || h.closest(":disabled,[aria-disabled=true],[inert]")) return;
    for (const svg of h.querySelectorAll("svg.ic[data-anim]:not([data-anim=''])")) if (host(svg) === h) play(svg);
  }
  function leave(h) {
    if (h) for (const svg of h.querySelectorAll("svg.ic[data-anim]:not([data-anim=''])")) if (host(svg) === h) release(svg);
  }
  // While a list scrolls under a still pointer, rows and buttons slide past it and each would start
  // a hover pose (a computed-style read plus an animation per icon, a forced style recalc each over
  // a long conversation). Scrolling is not hovering: the icon under the pointer is released and
  // nothing new plays until the pointer itself moves again after the scroll settles.
  const SCROLL_SETTLE = 150;
  let scrolling = 0, stale = false;
  function scrolled(e) {
    // a scroller away from the pointer slides nothing under it
    if (e.type === "scroll" && e.target instanceof Element && !e.target.matches(":hover")) return;
    clearTimeout(scrolling);
    scrolling = setTimeout(() => { scrolling = 0; }, SCROLL_SETTLE);
    if (!stale) { stale = true; pointerHost(null); }
  }
  document.addEventListener("wheel", scrolled, { passive: true, capture: true });
  document.addEventListener("scroll", scrolled, { passive: true, capture: true });
  document.addEventListener("pointermove", e => {
    if (!stale || scrolling || e.pointerType === "touch") return;
    stale = false;
    pointerHost(host(e.target));
  }, { passive: true });
  function pointerHost(next) {
    if (hovered === next) return;
    leave(hovered);
    hovered = next;
    enter(next);
  }
  const pointed = (node) => { if (!stale) pointerHost(host(node)); };
  document.addEventListener("pointerover", e => { if (e.pointerType !== "touch") pointed(e.target); });
  document.addEventListener("pointerout", e => { if (e.pointerType !== "touch") pointed(e.relatedTarget); });
  document.addEventListener("focusout", e => { const prev = host(e.target); if (prev !== host(e.relatedTarget) && prev !== hovered) leave(prev); });
  document.addEventListener("focusin", e => {
    const next = host(e.target);
    if (next !== host(e.relatedTarget) && e.target.matches?.(":focus-visible")) enter(next);
  });

  // The specimen and custom rows are rendered after this script loads.
  function enableKeyboard(root) {
    const candidates = [...root.querySelectorAll(rows)];
    const parentRow = root.closest(rows);
    if (parentRow) candidates.push(parentRow);
    for (const el of candidates) {
      if (!el.hasAttribute("tabindex") && !el.matches('a[href],button,[role="option"]') && el.querySelector("svg.ic")) el.tabIndex = 0;
    }
  }
  const resetReduced = () => {
    for (const svg of running.keys()) if (reduceMotion(svg)) cancel(svg);
    for (const [node, run] of poseState) {
      if (!node.isConnected || reduceMotion(node)) { run.cancel(); poseState.delete(node); }
    }
  };
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "attributes" || record.removedNodes.length) resetReduced();
      else for (const node of record.addedNodes) if (node instanceof Element) enableKeyboard(node);
    }
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-motion"] });
  reduced.addEventListener("change", resetReduced);
  enableKeyboard(document.documentElement);
})();
