// Browser-side layout assertions ported from apps/gui/scripts/layout/checks.js for Quattro Next.
// Injected into the page as window.__layout. Each returns findings: { check, detail, box }.
(() => {
  const TOL = 0.5;
  const visible = (el) => {
    if (!el || !el.getClientRects().length) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth)
      return false;
    const det = el.closest("details:not([open])");
    if (det && !el.closest("summary")) return false;
    for (let n = el; n && n !== document.body; n = n.parentElement) {
      const c = getComputedStyle(n);
      if (c.visibility === "hidden" || c.opacity === "0" || c.display === "none") return false;
      if (n.inert || n.closest("[inert]")) return false;
    }
    return true;
  };
  const box = (r, pad = 0) => ({
    x: r.left - pad,
    y: r.top - pad,
    width: r.width + 2 * pad,
    height: r.height + 2 * pad,
  });
  const name = (el) => {
    const cls =
      typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).join(".") : "";
    const txt = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 24);
    return `${el.tagName.toLowerCase()}${cls ? "." + cls : ""}${txt ? ` "${txt}"` : ""}`;
  };
  const ownText = (el) => [...el.childNodes].filter((n) => n.nodeType === 3 && n.textContent.trim());
  const ink = (el) => {
    if (el instanceof SVGSVGElement) return svgInk(el);
    const range = document.createRange();
    range.selectNodeContents(el);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    if (!rects.length || !(el.textContent || "").trim()) return el.getBoundingClientRect();
    const left = Math.min(...rects.map((r) => r.left));
    const right = Math.max(...rects.map((r) => r.right));
    const top = Math.min(...rects.map((r) => r.top));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    return new DOMRect(left, top, right - left, bottom - top);
  };
  function svgInk(svg) {
    const shapes = [...svg.querySelectorAll("path, circle, ellipse, rect, line, polyline, polygon")]
      .map((s) => s.getBoundingClientRect())
      .filter((r) => r.width > 0 || r.height > 0);
    if (!shapes.length) return svg.getBoundingClientRect();
    const left = Math.min(...shapes.map((r) => r.left));
    const top = Math.min(...shapes.map((r) => r.top));
    const right = Math.max(...shapes.map((r) => r.right));
    const bottom = Math.max(...shapes.map((r) => r.bottom));
    return new DOMRect(left, top, right - left, bottom - top);
  }
  const clips = (c) => /hidden|clip|auto|scroll/.test(c.overflowX) || /hidden|clip|auto|scroll/.test(c.overflowY);
  const ellipsis = (el, c) =>
    c.textOverflow === "ellipsis" || c.webkitLineClamp !== "none" || el.closest(".clip, [data-layout-clip]");

  /** Text cut off by its own box without an ellipsis, or sticking out of the box that clips it. */
  function overflow(root) {
    const out = [];
    for (const el of root.querySelectorAll("*")) {
      if (!visible(el) || !ownText(el).length) continue;
      const c = getComputedStyle(el);
      if (el.closest("pre, code, textarea, input, [data-layout-ignore]")) continue;
      if (
        clips(c) &&
        !ellipsis(el, c) &&
        (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2)
      ) {
        if (!/auto|scroll/.test(c.overflowX + c.overflowY))
          out.push({
            check: "clipped",
            detail: `${name(el)}: content ${el.scrollWidth}×${el.scrollHeight} in ${el.clientWidth}×${el.clientHeight}`,
            box: box(el.getBoundingClientRect(), 4),
          });
        continue;
      }
      const t = ink(el);
      if (el.matches("td, th")) {
        const er = el.getBoundingClientRect();
        if (t.right > er.right + 1 || t.left < er.left - 1) {
          if (!ellipsis(el, c))
            out.push({
              check: "overflows",
              detail: `${name(el)} sticks out of its own cell by ${Math.round(Math.max(t.right - er.right, er.left - t.left))} px`,
              box: box(er, 4),
            });
        }
        continue;
      }
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const pc = getComputedStyle(p);
        const scrollsX = /auto|scroll/.test(pc.overflowX) && p.scrollWidth > p.clientWidth + 1;
        const surface =
          p.matches("td, th") ||
          clips(pc) ||
          pc.backgroundColor !== "rgba(0, 0, 0, 0)" ||
          pc.borderTopWidth !== "0px" ||
          pc.boxShadow !== "none";
        if (!surface) continue;
        if (scrollsX) break;
        const pr = p.getBoundingClientRect();
        if (t.right > pr.right + 1 || t.left < pr.left - 1) {
          if (!ellipsis(el, c))
            out.push({
              check: "overflows",
              detail: `${name(el)} sticks out of ${name(p)} by ${Math.round(Math.max(t.right - pr.right, pr.left - t.left))} px`,
              box: box(pr, 4),
            });
        }
        break;
      }
    }
    return out;
  }

  /** In-flow siblings whose boxes overlap (fragment-aware for wrapped inline elements). */
  function overlap(root) {
    const out = [];
    const seen = new Set();
    for (const parent of [root, ...root.querySelectorAll("*")]) {
      if (parent instanceof SVGElement) continue;
      const kids = [...parent.children].filter((k) => {
        if (!visible(k)) return false;
        const c = getComputedStyle(k);
        return (
          !/absolute|fixed|sticky/.test(c.position) && c.display !== "contents" && !k.matches("[data-layout-ignore]")
        );
      });
      const rects = (el) => {
        if (getComputedStyle(el).display === "inline") {
          const rs = [...el.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
          if (rs.length) return rs;
        }
        return [el.getBoundingClientRect()];
      };
      for (let i = 0; i < kids.length; i++)
        for (let j = i + 1; j < kids.length; j++) {
          let hit = null;
          for (const a of rects(kids[i])) {
            for (const b of rects(kids[j])) {
              const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
              const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
              if (w > 1 && h > 1) {
                hit = { a, b, w, h };
                break;
              }
            }
            if (hit) break;
          }
          if (hit) {
            const { a, b, w, h } = hit;
            const key = name(kids[i]) + "|" + name(kids[j]);
            if (seen.has(key)) continue;
            seen.add(key);
            out.push({
              check: "overlap",
              detail: `${name(kids[i])} and ${name(kids[j])} overlap ${Math.round(w)}×${Math.round(h)} px`,
              box: box(
                new DOMRect(
                  Math.min(a.left, b.left),
                  Math.min(a.top, b.top),
                  Math.max(a.right, b.right) - Math.min(a.left, b.left),
                  Math.max(a.bottom, b.bottom) - Math.min(a.top, b.top),
                ),
                4,
              ),
            });
          }
        }
    }
    return out;
  }

  /** Markdown tables: cells never overlap and no text or inline child sticks out of its own cell. */
  function tables(els) {
    const out = [];
    for (const root of els) {
      for (const tbl of root.querySelectorAll("table")) {
        if (!visible(tbl)) continue;
        const tr = tbl.getBoundingClientRect();
        const rows = [...tbl.querySelectorAll("tr")];
        for (let i = 0; i + 1 < rows.length; i++) {
          const a = rows[i].getBoundingClientRect();
          const b = rows[i + 1].getBoundingClientRect();
          if (a.bottom > b.top + 1)
            out.push({
              check: "table overlap",
              detail: `table row ${i} overlaps row ${i + 1} by ${Math.round(a.bottom - b.top)} px`,
              box: box(tr, 4),
            });
        }
        for (const row of rows) {
          const cells = [...row.children];
          for (let i = 0; i + 1 < cells.length; i++) {
            const a = cells[i].getBoundingClientRect();
            const b = cells[i + 1].getBoundingClientRect();
            if (a.right > b.left + 1)
              out.push({
                check: "table overlap",
                detail: `table cell ${name(cells[i])} overlaps ${name(cells[i + 1])} by ${Math.round(a.right - b.left)} px`,
                box: box(tr, 4),
              });
          }
          for (const cell of cells) {
            const cr = cell.getBoundingClientRect();
            if (cr.width < 1 || cr.height < 1) continue;
            const ti = ink(cell);
            if (ti.right > cr.right + 1 || ti.left < cr.left - 1 || ti.bottom > cr.bottom + 1 || ti.top < cr.top - 1)
              out.push({
                check: "table cell overflow",
                detail: `${name(cell)} text ink sticks out of its cell by ${Math.round(Math.max(ti.right - cr.right, cr.left - ti.left, ti.bottom - cr.bottom, cr.top - ti.top))} px`,
                box: box(tr, 4),
              });
          }
        }
      }
    }
    return out;
  }

  /** No horizontal page overflow at the viewport level. */
  function viewportOverflow() {
    const doc = document.documentElement;
    if (doc.scrollWidth > doc.clientWidth + 1) {
      return [
        {
          check: "viewport overflow",
          detail: `document scrollWidth ${doc.scrollWidth} > clientWidth ${doc.clientWidth}`,
          box: { x: 0, y: 0, width: doc.clientWidth, height: Math.min(doc.clientHeight, 300) },
        },
      ];
    }
    return [];
  }

  /** Whether an element paints a plate of its own right now: a fill, a border or a shadow. */
  function painted(el) {
    const c = getComputedStyle(el);
    const clear = (v) => v === "transparent" || /[,/]\s*0\)$/.test(v);
    return (
      !clear(c.backgroundColor) || c.boxShadow !== "none" || (c.borderLeftWidth !== "0px" && !clear(c.borderLeftColor))
    );
  }

  let padSeq = 0;
  function padded(els, min = 4) {
    const out = [];
    for (const el of els) {
      if (!visible(el) || getComputedStyle(el).display === "inline") continue;
      const r = el.getBoundingClientRect();
      const cut = (node) => {
        for (let p = node.parentElement; p && p !== el; p = p.parentElement)
          if (clips(getComputedStyle(p))) return p.getBoundingClientRect();
        return r;
      };
      const clamp = (part, c) => {
        const left = Math.max(part.left, c.left);
        return new DOMRect(left, part.top, Math.max(0, Math.min(part.right, c.right) - left), part.height);
      };
      const icons = [...el.querySelectorAll("svg")].filter(visible).map((svg) => clamp(svgInk(svg), cut(svg)));
      const text = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.textContent.trim() || !visible(n.parentElement)) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        const c = cut(n);
        text.push(...[...range.getClientRects()].filter((q) => q.width > 0).map((q) => clamp(q, c)));
      }
      const parts = [...icons, ...text].filter((q) => q.width > 0);
      if (!parts.length) continue;
      const left = Math.min(...parts.map((q) => q.left)) - r.left;
      const right = r.right - Math.max(...parts.map((q) => q.right));
      if (!text.length && Math.abs(left - right) <= 1) continue;
      if (Math.min(left, right) < min - TOL) {
        const pad = ++padSeq;
        el.dataset.layoutPad = String(pad);
        out.push({
          check: "button padding",
          detail: `${name(el)}: ink ${left.toFixed(1)} px from left, ${right.toFixed(1)} px from right (min ${min})`,
          box: box(r, 4),
          pad,
        });
      }
    }
    return out;
  }

  window.__layout = { visible, ink, overflow, overlap, tables, viewportOverflow, padded, painted };
})();
