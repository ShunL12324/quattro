// Shared helpers for the spec. Every section file (js/sections/*.js) registers a
// render function with Q.section(id, fn); main.js runs them in page order.
(() => {
  const { animate, stagger } = Motion;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const I = (n, s = "row") => QIcons.icon(n, { size: s });
  const E = (id, opts = {}) => QEngines.engineMark(id, { size: 14, ...opts });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // One spring vocabulary for the whole product (mirrored in css/tokens.css).
  const SPRING = {
    snappy: { type: "spring", stiffness: 360, damping: 38 },
    follow: { type: "spring", stiffness: 900, damping: 60 }, // highlights that track the pointer
    detent: { type: "spring", stiffness: 480, damping: 30 },
    gentle: { type: "spring", stiffness: 240, damping: 31 },
    pop: { type: "spring", visualDuration: 0.36, bounce: 0.22 },
    fill: { type: "spring", visualDuration: 0.5, bounce: 0.1 },
  };

  // ------------------------------------------------------------------ sample team
  const M = {
    lead: { id: 1, name: "lead", role: "负责人", engine: "claude", lead: true, form: "director" },
    fe: { id: 2, name: "fe", role: "前端", engine: "agy", form: "hare" },
    be: { id: 3, name: "be", role: "后端", engine: "codex", form: "tapir" },
    be2: { id: 4, name: "be2", role: "数据库", engine: "codex", form: "bat" },
    rv: { id: 5, name: "rv", role: "评审", engine: "claude", form: "badger" },
  };

  // ------------------------------------------------------------------ avatar: drawn face
  /** Use the stored form when present. New members receive a form based on their ID. */
  const tile = (m, size = "") => {
    const { form } = m.form ? m : QAvatars.assign(m.id ?? m.name, { lead: m.lead });
    return `<span class="av ${size}" title="${m.name}">${QAvatars.portrait(form)}</span>`;
  };
  /** Working: a neutral dot that breathes beside a name. */
  const workDot = () => `<span class="work-dot" aria-label="工作中"></span>`;
  /** Presence: solid = online, hollow = offline. */
  const presence = (on) => `<span class="led ${on ? "white" : "off"}"></span>`;
  /** Flags that can coexist with any stage: a glyph plus words, never color alone. */
  const FLAGS = {
    review: ["flag--review", "stage-review", "待评审"],
    blocked: ["flag--blocked", "stage-blocked", "受阻"],
    needs: ["flag--needs", "at", "待你决定"],
  };
  const flag = (kind) => (FLAGS[kind] ? `<span class="flag ${FLAGS[kind][0]}">${I(FLAGS[kind][1], "inline")}${FLAGS[kind][2]}</span>` : "");

  // ------------------------------------------------------------------ stage pips
  const STAGES = ["待开始", "进行中", "已完成"];
  const DONE = STAGES.length - 1;
  const pipClass = (stage, i) => (stage >= DONE || i < stage ? "past" : i === stage ? "now" : "");
  /** Three fixed slots: past = solid dot, current = capsule, future = ring; done = a check.
   *  The stage is named in words beside it. lg adds the four names underneath. */
  function track(stage, { lg = false, bare = false, labels = STAGES } = {}) {
    const cls = ["track", lg && "track--lg", bare && "bare", stage >= DONE && "done"].filter(Boolean).join(" ");
    const pip = (i) => `<i class="${pipClass(stage, i)}"></i>`;
    const pips = STAGES.map((_, i) => i).map((i) => (lg ? `<span class="slot">${pip(i)}<span class="lbl ${pipClass(stage, i)}">${labels[i]}</span></span>` : pip(i))).join("");
    const txt = bare || lg ? "" : `<span class="stage-txt">${stageText(stage)}</span>`;
    return `<span class="${cls}" data-stage="${stage}"><span class="pips">${pips}</span>${txt}</span>`;
  }
  const stageText = (stage) => (stage >= DONE ? `${I("check", "inline")}已完成` : STAGES[stage]);
  /** Moves the capsule to `next` (DONE = finished): the old capsule shrinks to a dot while the next ring grows into one. */
  async function advance(el, next) {
    const pips = $$(".pips i", el), cur = +el.dataset.stage;
    const lg = el.classList.contains("track--lg");
    const W = lg ? [8, 26] : [6, 16];
    const grow = (p, from, to) => animate(p, { width: [from, to] }, SPRING.fill);
    if (pips[cur]) { pips[cur].className = "past"; grow(pips[cur], W[1], W[0]); }
    if (next < DONE) { pips[next].className = "now"; await grow(pips[next], W[0], W[1]); }
    else { el.classList.add("done"); pips.forEach((p) => (p.className = "past")); await animate($$(".pips i", el), { scale: [1, 1.35, 1] }, { delay: stagger(0.05), duration: 0.32 }); }
    pips.forEach((p) => (p.style.width = ""));
    el.dataset.stage = next;
    $$(".slot .lbl", el).forEach((s, i) => (s.className = `lbl ${pipClass(next, i)}`));
    const txt = $(".stage-txt", el);
    if (txt) {
      await animate(txt, { opacity: 0, y: -3 }, { duration: 0.1 });
      txt.innerHTML = stageText(next);
      animate(txt, { opacity: [0, 1], y: [3, 0] }, SPRING.snappy);
    }
  }

  // ------------------------------------------------------------------ odometer
  const odo = (n) => `<span class="odo" data-n="${n}">${String(n).split("").map((d) => `<span class="col" style="transform:translateY(${-d * 14}px)">${[...Array(10).keys()].map((k) => `<span>${k}</span>`).join("")}</span>`).join("")}</span>`;
  const setOdo = (el, n) => { const cols = $$(".col", el), s = String(n).padStart(cols.length, "0"); cols.forEach((c, i) => animate(c, { y: -s[i] * 14 }, SPRING.detent)); };

  // ------------------------------------------------------------------ lamps
  const lampOn = (el) => { el.classList.remove("off"); animate(el, { scale: [0.6, 1] }, SPRING.pop); };
  const lampOff = (el) => animate(el, { scale: [1, 0.7] }, { duration: 0.18 }).then(() => { el.classList.add("off"); animate(el, { scale: 1 }, SPRING.pop); });

  // ------------------------------------------------------------------ controls
  /**
   * Segmented control. The thumb's two edges are separate springs: the edge in the
   * direction of travel leads (stiff), the other follows (soft), so the thumb stretches
   * toward the new segment and then gathers itself in — a liquid slide, no bounce.
   * It reacts on pointerdown; the new segment's icon plays its own motion; ←/→ move.
   */
  const EDGE = { lead: { type: "spring", stiffness: 620, damping: 44 }, trail: { type: "spring", stiffness: 260, damping: 30 } };
  function initSeg(seg) {
    if (seg.dataset.ready) return; seg.dataset.ready = 1;
    const thumb = $(".thumb", seg), buttons = $$("button", seg);
    seg.setAttribute("data-sliding", ""); // its thumb is always there
    let L = 0, R = 0, runs = [];
    const paint = () => { thumb.style.transform = `translateX(${L - 3}px)`; thumb.style.width = `${R - L}px`; };
    const edges = (b) => [b.offsetLeft, b.offsetLeft + b.offsetWidth];
    function place(b, spring) {
      const [l2, r2] = edges(b);
      runs.forEach((r) => r.stop()); runs = [];
      if (!spring || !(R > L)) { L = l2; R = r2; return paint(); }
      const right = l2 > L;
      runs = [
        animate(L, l2, { ...(right ? EDGE.trail : EDGE.lead), onUpdate: (v) => { L = v; paint(); } }),
        animate(R, r2, { ...(right ? EDGE.lead : EDGE.trail), onUpdate: (v) => { R = v; paint(); } }),
      ];
    }
    function choose(b, fromKey = false) {
      if (b.classList.contains("on")) return;
      buttons.forEach((x) => x.classList.toggle("on", x === b));
      place(b, true);
      const ic = $("svg.ic[data-anim]:not([data-anim=''])", b);
      if (ic && Q.iconMotion) Q.iconMotion(ic, true);
      if (fromKey) b.click(); // pointer users get the native click on release
    }
    buttons.forEach((b) => b.addEventListener("pointerdown", (e) => { if (e.button === 0) choose(b); }));
    seg.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      const i = buttons.findIndex((b) => b.classList.contains("on")), next = buttons[i + (e.key === "ArrowRight" ? 1 : -1)];
      if (next) { e.preventDefault(); next.focus(); choose(next, true); }
    });
    const init = () => { const on = $("button.on", seg); if (on && on.offsetWidth) place(on, false); };
    requestAnimationFrame(init); document.fonts?.ready.then(init); setTimeout(init, 400);
    new ResizeObserver(init).observe(seg);
  }

  /**
   * Switch. Pressing stretches the knob toward where it will go (anticipation);
   * releasing sends it across while it gathers back to a circle on a softer spring;
   * the track color crossfades underneath. Travel = track 40 − 2×3 inset − knob 18.
   */
  const KNOB = 18, STRETCH = 24, TRAVEL = 16;
  function initSwitch(t) {
    if (t.dataset.ready) return; t.dataset.ready = 1;
    const knob = $(".knob", t);
    const isOn = () => t.dataset.switch === "1";
    const rest = (on, anim) => {
      const o = anim ? SPRING.detent : { duration: 0 };
      animate(knob, { x: on ? TRAVEL : 0 }, o);
      animate(knob, { width: KNOB }, anim ? { type: "spring", stiffness: 300, damping: 26 } : { duration: 0 });
    };
    const set = (on, anim) => { t.dataset.switch = on ? "1" : "0"; t.classList.toggle("on", on); t.setAttribute("aria-checked", on); rest(on, anim); };
    t.setAttribute("role", "switch");
    t.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      // grow toward the far side: from the left edge when off, from the right edge when on
      animate(knob, isOn() ? { width: STRETCH, x: TRAVEL - (STRETCH - KNOB) } : { width: STRETCH }, SPRING.snappy);
    });
    t.addEventListener("pointerleave", () => rest(isOn(), true));
    t.addEventListener("click", () => set(!isOn(), true));
    set(isOn(), false);
  }

  /** Fills [data-i] icons, [data-eng] marks, [data-mark] logos, and wires controls. */
  function hydrate(root = document) {
    $$("[data-i]", root).forEach((el) => (el.outerHTML = I(el.dataset.i, el.dataset.size)));
    $$("[data-eng]", root).forEach((el) => (el.outerHTML = E(el.dataset.eng, { size: +(el.dataset.size || 14) })));
    $$("[data-mark]", root).forEach((el) => {
      if (el.dataset.done) return; el.dataset.done = 1;
      const v = el.dataset.mark, anim = ["working", "beacon"].includes(v) ? v : "";
      el.insertAdjacentHTML("afterbegin", QLogo.mark({ size: +(el.dataset.size || 96), variant: anim ? "signal" : v, anim }));
    });
    $$("[data-seg]", root).forEach(initSeg);
    $$("[data-switch]", root).forEach(initSwitch);
  }

  /** Scales each 1280px window mockup to its column. */
  function fitWindows() {
    $$(".win-fit").forEach((f) => {
      const w = $(".win", f); if (!w) return;
      const s = Math.min(1, f.clientWidth / 1280);
      w.style.transform = `scale(${s})`;
      f.style.height = w.offsetHeight * s + "px";
    });
  }

  // ------------------------------------------------------------------ sections
  const sections = [];
  // render(el) fills the section; after() runs once everything is hydrated (wiring, demos).
  const section = (id, render, after) => sections.push({ id, render, after });

  window.Q = { animate, stagger, $, $$, I, E, wait, SPRING, M, tile, workDot, presence, flag, STAGES, DONE, track, advance, odo, setOdo, lampOn, lampOff, initSeg, initSwitch, hydrate, fitWindows, section, sections };
})();
