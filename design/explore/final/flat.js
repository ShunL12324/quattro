// The floor without 3D: the same calls as floor/index.ts, one flat row of desk groups with the heads of their people.
export function mountFlat(host, on) {
  const row = document.createElement("div");
  row.className = "flat";
  host.append(row);
  let focus = null, state = { groups: [], people: [] };
  const place = () => {
    const o = host.getBoundingClientRect(), rel = (el) => { const r = el.getBoundingClientRect(); return { x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height }; };
    on.onPlace([...row.children].map((el) => {
      const r = rel(el);
      return { id: el.dataset.id, corners: [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]].map(([x, y]) => ({ x, y })), label: { x: r.x, y: r.y + r.h + 4 }, shown: Math.max(0, Math.min(1, (o.width - r.x - 40) / 60, (r.x + r.w - 20) / 40)) };
    }));
  };
  const draw = () => {
    const at = (id) => state.people.filter((p) => (id === "lead" ? p.lead : id === "free" ? !p.lead && !p.at : p.at === id));
    row.replaceChildren(...[{ id: "lead" }, ...state.groups, { id: "free" }].map((g) => {
      const b = document.createElement("button"), l = at(g.id);
      b.type = "button"; b.className = "flat-group"; b.dataset.id = g.id; b.dataset.state = g.state ?? ""; b.tabIndex = -1;
      b.innerHTML = l.slice(0, 6).map((p) => `<img alt="" src="${on.head(p.figure)}">`).join("") + (l.length > 6 ? `<span>+${l.length - 6}</span>` : "");
      b.onclick = () => (g.state ? on.onGroup(g.id) : g.id === "free" && on.onFree());
      return b;
    }));
    look();
  };
  const look = () => { const el = focus && row.querySelector(`[data-id="${CSS.escape(focus)}"]`); row.scrollTo({ left: el ? el.offsetLeft - (row.clientWidth - el.offsetWidth) / 2 : 0, behavior: "smooth" }); for (const c of row.children) c.classList.toggle("away", !!el && c !== el); place(); };
  row.addEventListener("scroll", place);
  const seen = new ResizeObserver(place); seen.observe(host);
  return { set(s) { state = s; draw(); }, look(id) { focus = id; look(); }, theme() {}, hover() {}, stop() { seen.disconnect(); row.remove(); } };
}
