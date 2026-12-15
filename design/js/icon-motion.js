// Each motion is performed by the glyph's own ink and ends at its original drawing.
// Coordinates and transform origins are in the SVG's local 24 × 24 viewBox.
(() => {
  // Native timelines also run when the handbook is opened offline.
  const token = (key, fallback) => getComputedStyle(document.documentElement).getPropertyValue(key).trim() || fallback;
  // A CSS time in ms; a minified build writes 200ms as .2s
  const toMs = (time) => parseFloat(time) * (/\ds\s*$/.test(time) ? 1000 : 1);
  const snappy = token("--ease", "ease-out"), gentle = token("--flow", "ease-in-out");
  const detent = token("--settle", "ease-out"), pop = detent;
  const rest = "none", center = "12px 12px";
  const translate = (x, y) => `translate(${x}px,${y}px)`;
  const rotate = angle => `rotate(${angle}deg)`;
  const scale = (x, y = x) => `scale(${x},${y})`;

  // Two kinds of motion:
  //  pose    — the glyph moves to a pose and HOLDS it while hovered, then springs home on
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
  const nudge = (target, x, y, opts) => pose(target, { x, y }, center, opts);
  const rock = (target, angle, origin, opts) => pose(target, { r: angle }, origin, opts);
  const press = (target, x, y, origin, opts) => pose(target, { sx: x, sy: y }, origin === "center" ? center : origin, opts);
  const trace = (target, gap, opts) => track(target,
    [0, gap, 0].map(offset => ({ strokeDasharray: "1 2", strokeDashoffset: String(offset) })), opts);
  // The first and last keyframes use the authored path, so folds and sliders
  // keep their anchor points and respect subsequent changes to the rest shape.
  const bend = (target, to, opts) => track(target, node =>
    [node.getAttribute("d"), to, node.getAttribute("d")].map(d => ({ d: `path('${d}')` })), opts);

  const motions = {
    steps: [gesture(".ln", [rest, translate(1.5,-1.2), rest], {step:42,duration:265})],
    tokens: [nudge(".reed", 1, -1.4, {step: 45})],
    wake: [rock(".mv", 30, center), nudge(".ln", 0, -1.5, {step: 45})],
    process: [press(".mv", 1.1, .45, center, {once: true})],
    download: [nudge(".mv", 0, 2)],
    send: [track(".mv", [
      { transform: rest, opacity: 1 }, { transform: translate(0, -4), opacity: 0, offset: .43 },
      { transform: translate(0, 3), opacity: 0, offset: .44 }, { transform: rest, opacity: 1 },
    ], { duration: 330 })],
    at: [trace(".draw", .46, { duration: 360 })],
    hash: [trace("path", .68, { duration: 210, step: 38 })],
    attach: [rock(".mv", -12, "10.6px 4.4px", { ease: gentle })],
    file: [bend(".fold", "M12.7 4.2V5.3Q14.2 7.3 16.4 8.6L18.4 10", { ease: detent })],
    image: [
      nudge(".sun", 1.2, -1.6, { ease: gentle }),
      bend(".hills", "M5.2 17.7 8.1 14.4Q9.2 13.3 10.3 14.4L12.4 16 15.3 11.6Q16.4 10.5 17.5 11.6L20.2 15.1", { delay: 30 }),
    ],
    reply: [nudge(".mv", -1.8, 0)],
    chat: [trace(".draw", .82, { duration: 260 })],
    quartet: [nudge(".q0,.q1,.q2,.q3", 0, -2.2, { duration: 220, step: 48, ease: pop })],

    tasks: [trace(".ln", .60, { duration: 230, step: 42 })],
    board: [press(".ln", 1, .52, "12px 8.7px", { duration: 220, step: 50 })],
    stages: [
      press("path:nth-child(2)", 1.28, 1, "10.65px 12px", { once: true }),
      track("path:nth-child(n+3)", [{ opacity: .4 }, { opacity: 1 }, { opacity: .4 }], { duration: 210, delay: 80, step: 70 }),
    ],
    "stage-queued": [rock(".mv", -38, center, { once: true })],
    "stage-active": [gesture(".spin", [rest, rotate(360)], { duration: 415, ease: gentle })],
    "stage-review": [gesture(".lamp", [rest, translate(-1.7, 0), translate(1.7, 0), rest], { duration: 350 })],
    "stage-done": [
      gesture(".stamp",[rest,scale(.82),scale(1.06),rest],{duration:315}),
      track(".draw",[{strokeDasharray:"1 2",strokeDashoffset:"1"},{strokeDasharray:"1 2",strokeDashoffset:"0"}],{duration:310,ease:snappy})
    ],
    "stage-blocked": [track(".draw", [
      { strokeDashoffset: "0", transform: rest },
      { strokeDashoffset: ".67", transform: translate(1, -1) },
      { strokeDashoffset: "0", transform: rest },
    ].map(frame => ({ ...frame, strokeDasharray: "1 2" })), { duration: 300 })],
    lamp: [press(".lamp", 1.4, 1.4, "12px 11.8px", { ease: pop })],
    beacon: [press(".b1,.b2", 1.13, 1.04, center, { duration: 240, step: 80, ease: gentle })],
    branch: [trace(".ln", .86, { duration: 335 })],
    clock: [gesture(".mv", [rest, rotate(30), rest], { duration: 285, ease: detent })],

    team: [nudge(".hop", 0, -1.4, { duration: 230, step: 75 })],
    baton: [gesture(".mv", [rest, rotate(-14), rotate(5), rest], { origin: "17px 17px", duration: 380, ease: detent })],
    recruit: [gesture(".mv", [rest, "rotate(45deg) scale(.85)", rotate(90)], { origin: "17.7px 16.8px", duration: 300 })],
    person: [gesture(".hop", [rest, "translateY(1.2px) rotate(5deg)", rest], { origin: "12px 12px", ease: gentle })],

    search: [nudge(".mv", 1.7, 1.7)],
    plus: [press(".mv", 1, .47, center, { once: true })],
    close: [rock(".pa", 13, center), rock(".pb", -13, center)],
    check: [track(".draw",[{strokeDasharray:"1 2",strokeDashoffset:"1"},{strokeDasharray:"1 2",strokeDashoffset:"0"}],{duration:290,ease:snappy})],
    "chevron-down": [gesture(".mv", [rest, "translateY(1.5px) scaleY(.78)", rest], { origin: "12px 13px" })],
    "chevron-right": [nudge(".mv", 2.2, 0, { duration: 270 })],
    "arrow-right": [press(".shaft", 1.14, 1, "4.7px 12px"), nudge(".mv", 2, 0)],
    more: [press(".hop", 1.42, 1.42, "center", { duration: 200, step: 55, box: "fill-box" })],
    retry: [gesture(".mv", [rest, rotate(-360)], { duration: 410, ease: snappy })],
    stop: [press(".mv", .77, .77, center, { once: true })],
    pause: [nudge(".hop:first-child", 1.3, 0), nudge(".hop:last-child", -1.3, 0)],
    play: [gesture(".mv", [rest, translate(-.8, 0), translate(2, 0), rest], { duration: 310 })],
    edit: [gesture(".mv", [rest, translate(-1.5, 1), translate(.9, -.7), rest], { duration: 315 })],
    copy: [nudge(".pa", 1.4, 1.4), nudge(".pb", -.8, -.8)],
    trash: [rock(".pa", -14, "18px 7.6px", { ease: gentle })],
    external: [nudge(".mv", 1.8, -1.8)],
    filter: [
      nudge(".pa", 2, 0), nudge(".pb", -2, 0),
      bend(".ln:first-child", "M4.6 8.2H10.2M15.2 8.2H19.4"),
      bend(".ln:nth-child(2)", "M4.6 15.8H10M15 15.8H19.4"),
    ],
    pin: [nudge(".mv", -1.65, 1.65, { ease: detent })],
    library: [rock(".mv", 16, "14.4px 19.6px", { ease: gentle })],
    folder: [bend(".flap", "M3.3 9.1Q3.3 3.6 7.5 3.6H8.9C11.2 3.6 11.2 6.1 13.6 6.1H16.5Q20.7 6.1 20.7 11.8", { ease: gentle })],
    terminal: [track(".lamp", [{ opacity: 1 }, { opacity: .16 }, { opacity: 1 }], { duration: 245 })],

    dial: [rock(".mv", 36, center, { ease: detent })],
    sidebar: [nudge(".mv", -2.4, 0)],
    panel: [nudge(".mv", 2.4, 0)],
    bell: [gesture(".mv", [rest, rotate(12), rotate(-8), rotate(4), rest], { origin: "12px 5px", duration: 620 }), gesture(".clapper", [rest, rotate(-17), rotate(10), rest], { origin: "12px 10px", delay: 60, duration: 560 })],
    theme: [gesture(".mv", [rest, rotate(360)], { origin: center, duration: 405, ease: gentle })],
    warning: [nudge(".mv", 0, 1.45, { once: true }), press(".lamp", 1.3, 1.3, "12px 16.1px", { once: true, delay: 90 })],
    link: [nudge(".pa", -1.5, 1.5), nudge(".pb", 1.5, -1.5),
      track(".mid", [{ opacity: 1 }, { opacity: .2 }, { opacity: 1 }])],
    command: [trace(".draw", .28, { duration: 385 })],

    "win-min": [gesture(".mv", [rest, "translateY(1.5px) scaleX(.78)", rest], { duration: 260 })],
    "win-max": [press(".mv", 1.2, 1.2, center, { duration: 275 })],
    "win-restore": [nudge(".pa", -1.25, 1.25), nudge(".pb", 1.25, -1.25)],
    "win-close": [press(".pa,.pb", .67, .67, center, { duration: 205, step: 45 })],
  };

  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  function reduceMotion(svg) {
    const mode = svg.closest("[data-motion]")?.dataset.motion;
    return mode === "reduce" || (mode !== "full" && reduced.matches);
  }

  // Gestures: lengthened to a readable minimum and eased as ONE continuous curve
  // (out-and-back keyframes share a smooth in-out; single sweeps keep a spring).
  const SMOOTH = gentle;
  const MIN_MS = toMs(token("--step","260ms"));
  Q.iconTiming = name => {
    const recipe=motions[name]||motions[QIcons.ICONS[name].anim];
    const holds=recipe.some(item=>item.pose&&!item.once&&!item.step);
    return holds ? "停留 "+MIN_MS+" ms　回位 "+toMs(token("--fade","160ms"))+" ms"
      : "单笔最长 "+Math.max(MIN_MS,...recipe.map(item=>item.duration))+" ms";
  };
  const running = new Map();           // svg -> Set<Animation> (gestures in flight)
  function cancel(svg) {
    const group = running.get(svg);
    if (group) for (const animation of group) animation.cancel();
    running.delete(svg);
  }
  const transformOf = (st) => `translate(${st.x}px,${st.y}px) rotate(${st.r}deg) scale(${st.sx},${st.sy})`;
  const REST = { x: 0, y: 0, r: 0, sx: 1, sy: 1 };
  const poseFrames = (item) => [rest, transformOf({ ...REST, ...item.pose }), rest]
    .map(transform => ({ transform, transformOrigin: item.origin, transformBox: item.box }));

  // Interrupt from the displayed matrix. Release always restores the authored SVG.
  const HOLD_IN = MIN_MS, HOLD_OUT = toMs(token("--fade","160ms"));
  const poseState = new Map();
  function holdTo(node, item, target, duration, delay) {
    const from = getComputedStyle(node).transform;
    poseState.get(node)?.cancel();
    const to = target === REST ? rest : transformOf({ ...REST, ...target });
    const run = node.animate([from, to].map(transform => ({
      transform, transformOrigin: item.origin, transformBox: item.box,
    })), { duration, delay, easing: target === REST ? snappy : detent, fill: "both" });
    poseState.set(node, run);
    if (target === REST) run.onfinish = () => {
      run.cancel();
      if (poseState.get(node) === run) poseState.delete(node);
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
  // Leaving: held poses spring home; gestures keep playing to their natural end.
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
    for (const [selector, property, value] of [
      [".pa", "transform", on ? translate(-2, 2) : rest],
      [".pb", "transform", on ? translate(2, -2) : rest],
      [".mid", "opacity", on ? "0" : "1"],
    ]) {
      const node = svg.querySelector(selector);
      if (!node) continue;
      const previous = getComputedStyle(node)[property];
      node.style[property] = value;
      if (!reduceMotion(svg)) group.add(node.animate([{ [property]: previous }, { [property]: value }], { duration: 240, easing: snappy }));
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
