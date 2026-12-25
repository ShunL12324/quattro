// The office across the top of the middle column: the floor (3D or flat), the words on it, its height, the question answered on it.
// The chat goes on beneath it: the band covers its upper end, so a new height never moves a message.
import { mountFlat } from "./flat.js";
const real = Object.values(import.meta.glob("./floor/index.ts", { eager: true }))[0];

export function mountOffice(body, history, on) {
  const box = document.createElement("section");
  box.className = "of";
  box.innerHTML = `<div class="of-floor"></div><div class="of-words"></div><div class="of-grip" role="separator" aria-orientation="horizontal" tabindex="0"></div>`;
  body.append(box);
  const [floorBox, words, grip] = box.children;
  // more groups to a side: an arrow that goes there
  const arrows = [-1, 1].map((d) => { const b = document.createElement("button"); b.type = "button"; b.className = `of-more ${d < 0 ? "to-left" : ""}`; b.innerHTML = window.QIcons.icon("chevron-right", { size: 16 }); b.hidden = true; b.onclick = () => floor.side?.(d); box.append(b); return b; });
  const more = (m) => arrows.forEach((b, i) => { b.hidden = !(i ? m?.right : m?.left); });
  const tip = Object.assign(document.createElement("div"), { className: "of-tip" });
  body.append(tip);

  // ---- height: about a quarter of the window, what the boss chose if it still fits, a strip when the window is low
  let chosen = +(sessionStorage.getItem("floor") ?? 0), height = 0, flat = false;
  const limits = () => [flat ? 128 : 150, Math.max(150, Math.round(body.clientHeight * 0.6))];
  function fit() {
    const [least, most] = limits(), h = flat ? 128 : Math.min(most, Math.max(least, chosen || Math.round(body.clientHeight * 0.27)));
    if (h === height) return;
    const at = history.scrollTop + h - height; height = h;
    body.style.setProperty("--floor", `${h}px`);
    history.scrollTop = at;
    grip.setAttribute("aria-valuenow", h);
  }
  const choose = (h) => { chosen = h; sessionStorage.setItem("floor", h); fit(); };
  new ResizeObserver(fit).observe(body);
  grip.addEventListener("pointerdown", (e) => {
    const y = e.clientY, from = height;
    grip.setPointerCapture(e.pointerId);
    const move = (m) => choose(from + m.clientY - y);
    grip.addEventListener("pointermove", move);
    grip.addEventListener("lostpointercapture", () => grip.removeEventListener("pointermove", move), { once: true });
  });
  grip.addEventListener("dblclick", () => choose(0));
  grip.addEventListener("keydown", (e) => { const d = { ArrowUp: -16, ArrowDown: 16 }[e.key]; if (d) { e.preventDefault(); choose(height + d); } });

  // ---- the words: one label under each group, kept in step with the floor
  let places = [], seen = null, asking = null;
  const labels = new Map();
  const calls = {
    head: on.headOf,
    onGroup: (id) => on.open(id), onPerson: (n) => on.person(n), onFree: () => on.free(),
    onHover: (id, name) => { for (const [k, el] of labels) el.classList.toggle("is-over", k === id); tip.classList.toggle("on", !!name); if (name) tip.innerHTML = on.tip(name); },
    onPlace: (l, view) => { places = l; more(view?.more); put(); },
  };
  floorBox.addEventListener("pointermove", (e) => { const r = body.getBoundingClientRect(); tip.style.transform = `translate(${Math.min(e.clientX - r.left + 14, r.width - 220)}px, ${e.clientY - r.top + 16}px)`; });
  floorBox.addEventListener("pointerleave", () => tip.classList.remove("on"));

  function write() {
    const left = new Set(labels.keys());
    for (const p of places) {
      const s = on.label(p.id); if (!s) continue;
      left.delete(p.id);
      let el = labels.get(p.id);
      if (!el) { el = document.createElement("div"); el.className = "of-label"; words.append(el); labels.set(p.id, el); }
      const group = p.id !== "lead" && p.id !== "free", key = JSON.stringify([s, seen, asking]);
      if (el.dataset.key === key) continue;
      el.dataset.key = key; el.dataset.tone = s.tone ?? "";
      el.classList.toggle("is-here", p.id === seen);
      el.innerHTML = `${group ? `<button type="button" class="of-title" data-open="${p.id}">${s.title}</button>` : `<span class="of-title">${s.title}</span>`}${s.ask ? `<button type="button" class="of-note of-answer" aria-expanded="${asking === p.id}">${s.note}</button>` : s.note ? `<span class="of-note">${s.note}</span>` : ""}`;
      const a = el.querySelector(".of-answer"); if (a) a.onclick = () => ask(asking === p.id ? null : p.id);
    }
    for (const id of left) { labels.get(id).remove(); labels.delete(id); }
  }
  let known = "";
  function put() {
    const ids = places.map((p) => p.id).join(); if (ids !== known) { known = ids; write(); }
    for (const p of places) {
      const el = labels.get(p.id); if (!el) continue;
      const xs = p.corners.map((c) => c.x), inside = p.label.x >= 0 && p.label.x + Math.min(el.scrollWidth, p.width ?? 260) <= body.clientWidth + 4, shown = inside ? p.shown ?? 1 : 0;
      el.style.transform = `translate(${Math.round(p.label.x)}px, ${Math.round(p.label.y)}px)`;
      el.style.maxWidth = `${Math.round(p.width ?? Math.max(132, Math.min(260, Math.max(...xs) - p.label.x)))}px`;
      el.style.opacity = shown; el.inert = shown < 0.4;
    }
    hang();
  }

  // ---- a question, answered where it is asked
  let card = null;
  function ask(id) {
    if (id === undefined) return asking;
    asking = id; card?.remove(); card = null;
    if (id) { card = document.createElement("div"); card.className = "of-card"; card.innerHTML = on.decision(id); body.append(card); hang(); card.querySelector(".choice")?.focus({ preventScroll: true }); }
    write();
  }
  function hang() {
    const p = card && places.find((x) => x.id === asking); if (!p) return;
    const w = card.offsetWidth, x = Math.max(12, Math.min(body.clientWidth - w - 12, p.label.x - 12)), y = Math.min(box.offsetTop + p.label.y + 44, body.clientHeight - card.offsetHeight - 12);
    card.style.transform = `translate(${x}px, ${Math.max(8, y)}px)`;
  }
  document.addEventListener("pointerdown", (e) => { if (card && !e.target.closest(".of-card, .of-answer")) ask(null); });

  // ---- 3D, or flat without it
  let floor, data = null;
  const gl = () => { try { return !!document.createElement("canvas").getContext("webgl2"); } catch { return false; } };
  if (real && !on.flat && gl()) floor = real.mountFloor(floorBox, { theme: on.theme(), ...calls, onFail: goFlat });
  else goFlat();
  function goFlat() { floor?.stop?.(); floorBox.replaceChildren(); flat = true; box.classList.add("is-flat"); floor = mountFlat(floorBox, calls); if (data) { floor.set(data); fit(); floor.look(seen, { ms: 0 }); } }
  floorBox.addEventListener("click", (e) => { if (seen && !e.defaultPrevented && !e.target.closest("button")) on.home(); });
  fit();
  return {
    ask, bottom: () => box.getBoundingClientRect().bottom, theme: (t) => floor.theme(t),
    set: (d) => { data = d; floor.set(d); known = ""; put(); },
    words: () => { grip.setAttribute("aria-label", on.word("grip")); grip.title = on.word("grip"); for (const b of arrows) b.setAttribute("aria-label", b.title = on.word("moreGroups")); write(); },
    look: (id) => { seen = id; box.classList.toggle("is-near", !!id); floor.look(id, { ms: 420 }); write(); },
  };
}
